import json
import tempfile
import threading
import unittest
import urllib.request
import urllib.error
from http.server import ThreadingHTTPServer
from pathlib import Path

from monitor.server import config, control, deepseek, parsers, app

ROOT = Path(__file__).resolve().parents[2]

class SecurityPerfTests(unittest.TestCase):
    def test_redaction_env_and_credentials(self):
        text = config.redact_text('hello CUSTOM_API_KEY=abcdefghi {"DEEPSEEK_API_KEY": "12345678"} DB_PASSWORD=secret123 AKIA1234567890ABCDEF eyJabcdefghijk.abcdefghijk.abcdefghijk Basic abcdefghijklmnop https://user:password@example.test')
        for secret in ("abcdefghi", "12345678", "secret123", "AKIA1234567890ABCDEF", "abcdefghijk.abcdefghijk.abcdefghijk", "abcdefghijklmnop", "user:password"):
            self.assertNotIn(secret, text)
        self.assertIn("hello CUSTOM_API_KEY=***REDACTED***", text)
        self.assertIn('{"DEEPSEEK_API_KEY": "***REDACTED***"}', text)

    def test_control_atomic_retry_and_intervention_trim(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); path=root/'atomic'; real=control.os.replace; attempts=[]
            def flaky(a,b):
                attempts.append(1)
                if len(attempts)<3: raise PermissionError()
                return real(a,b)
            control.os.replace=flaky
            try: control._atomic_write(path,b'ok')
            finally: control.os.replace=real
            self.assertEqual(path.read_bytes(),b'ok'); self.assertEqual(len(attempts),3)
            items=[]
            for i in range(502): items.append({"id":f"{i:032x}","created_at":str(i),"target":"all","priority":"normal","action":"note","message":"x","status":"acknowledged" if i==501 else ("dismissed" if i<3 else "pending")})
            control._save_interventions(root,items)
            got,_=control.enqueue_intervention(root,{"target":"all","priority":"normal","action":"note","message":"new"})
            stored=control.list_interventions(root)
            self.assertEqual(len(stored),500); self.assertTrue(any(x["status"]=="acknowledged" for x in stored)); self.assertEqual(stored[-1]["id"],got["id"])

    def test_codex_no_ghost_series(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'x.jsonl'; rows=[{"type":"event_msg","timestamp":"2026-01-01T00:00:00Z","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":10,"cached_input_tokens":2,"output_tokens":3,"total_tokens":13}}}},{"type":"event_msg","timestamp":"2026-01-01T00:00:01Z","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":2}},"info":{}}}]
            p.write_text(''.join(json.dumps(x)+'\n' for x in rows),encoding='utf-8')
            result=parsers.parse_codex(p); self.assertEqual(len(result['series']),1)

    def test_gemini_series_and_discovery_sample(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); session=root/'abcd'; log=session/'.system_generated'/'logs'/'transcript.jsonl'; log.parent.mkdir(parents=True)
            log.write_text(json.dumps({"type":"USER_INPUT","content":"hello","step_index":1})+'\n'+json.dumps({"type":"PLANNER_RESPONSE","input_tokens":10,"cache_read_tokens":2,"output_tokens":4,"timestamp":"2026-01-01T00:00:00Z"})+'\n',encoding='utf-8')
            self.assertEqual(parsers.discover_antigravity(root)[0]['title'],'hello')
            parsed=parsers.parse_antigravity(root,'abcd'); self.assertEqual(len(parsed['series']),1); self.assertEqual(parsed['series'][0]['cumulative_total'],16)
            with self.assertRaises(ValueError):
                parsers.parse_antigravity(root, "../escape")

    def test_deepseek_negative_and_env_signature(self):
        with tempfile.TemporaryDirectory() as d:
            env=Path(d)/'.env'; env.write_text('CUSTOM_API_URL=https://api.deepseek.com\nCUSTOM_API_KEY=12345678\n',encoding='utf-8'); service=deepseek.DeepSeekService(env)
            self.assertEqual(service._finite_amount(-2),-2.0); a=service._settings()['_pal_env_fingerprint']; env.write_text('CUSTOM_API_URL=https://api.deepseek.com\nCUSTOM_API_KEY=876543210000\n',encoding='utf-8'); b=service._settings()['_pal_env_fingerprint']; self.assertNotEqual(a,b)


    def test_live_host_validation_and_single_use_bootstrap(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); server=app.MonitorServer(("127.0.0.1",0),app.Handler,token="secret-token",port=0,
                runtime_dir=root/"runtime",antigravity_root=root/"ag",codex_root=root/"codex",codex_archive_root=root/"archive",
                pal_log=root/"pal.log",shim_sync_enabled=False,pal_env=root/".env",provider_usage_log=root/"usage.jsonl")
            server.bootstrap_code="one-shot"; server.bootstrap_expires=__import__('time').monotonic()+30
            thread=threading.Thread(target=server.serve_forever,daemon=True); thread.start()
            url=f"http://127.0.0.1:{server.port_number}/api/auth/exchange"
            try:
                request=urllib.request.Request(url,data=b'{"code":"one-shot"}',headers={"Content-Type":"application/json","Host":"evil.test"},method="POST")
                with self.assertRaises(urllib.error.HTTPError) as bad: urllib.request.urlopen(request)
                self.assertEqual(bad.exception.code,421)
                def exchange(code):
                    req=urllib.request.Request(url,data=json.dumps({"code":code}).encode(),headers={"Content-Type":"application/json"},method="POST")
                    try:
                        with urllib.request.urlopen(req) as response: return response.status,json.loads(response.read())
                    except urllib.error.HTTPError as exc: return exc.code,json.loads(exc.read())
                status,payload=exchange("one-shot"); self.assertEqual(status,200); self.assertEqual(payload["token"],"secret-token")
                status,payload=exchange("one-shot"); self.assertEqual(status,401); self.assertEqual(payload["error"],"invalid_or_expired_code")
            finally:
                server.shutdown(); server.server_close(); thread.join(timeout=2)

    def test_bridge_sandbox_monotone(self):
        from monitor.hooks import pal_codex_bridge as bridge
        state={"next_codex":{"model":"gpt-6-luna","reasoning_effort":"high","sandbox":"workspace-write"}}
        cmd,_,_=bridge._configure_command(["-C","/repo","exec","--sandbox","workspace-write","--","--yolo"],state,Path(tempfile.gettempdir()))
        self.assertIn("--sandbox",cmd); self.assertIn("workspace-write",cmd); self.assertIn("--yolo",cmd)
        readonly={"next_codex":{"model":"gpt-6-luna","reasoning_effort":"high","sandbox":"read-only"}}
        cmd,_,_=bridge._configure_command(["-s=workspace-write","exec"],readonly,Path(tempfile.gettempdir()))
        self.assertEqual(cmd[cmd.index("--sandbox")+1],"read-only")
        cmd,_,_=bridge._configure_command(["exec","-c","sandbox_mode=workspace-write","-a=never"],state,Path(tempfile.gettempdir()))
        self.assertNotIn("sandbox_mode=workspace-write",cmd); self.assertNotIn("-a=never",cmd)
        cmd,_,_=bridge._configure_command(["-C","exec","exec","--sandbox","read-only"],state,Path(tempfile.gettempdir()))
        self.assertEqual(cmd[cmd.index("-C")+1],"exec")
        self.assertEqual(cmd[cmd.index("--sandbox")+1],"read-only")

if __name__ == '__main__': unittest.main()
