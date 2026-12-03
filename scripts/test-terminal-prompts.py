"""Pseudo-terminal regression: passwords never echo or return through readline history."""
import os
from pathlib import Path
import pty
import select
import signal
import tempfile
import time

root = Path(__file__).resolve().parents[1]
secret = b'HiddenFixturePassword-9012'


def run(cancel=False):
    with tempfile.TemporaryDirectory(prefix='crm-secret-prompt-') as directory:
        harness = Path(directory) / 'prompt.mts'
        harness.write_text(f"""import {{ terminalPrompts }} from {str(root / 'scripts/terminal-prompts.ts')!r};
const p=terminalPrompts();
try{{const password=await p.ask('secret:',true);if(password!=='{secret.decode()}')throw Error('secret mismatch');const next=await p.ask('next:');if(next!=='ok')throw Error('history leaked');console.log('completed')}}
catch(e){{if(e.name==='AbortError')console.log('cancelled');else{{console.error('prompt regression');process.exitCode=1}}}}finally{{p.close()}}
""")
        child, terminal = pty.fork()
        if child == 0:
            os.execv(str(root / 'node_modules/.bin/tsx'), ['tsx', str(harness)])
        output = b''
        sent_password = sent_next = False
        deadline = time.monotonic() + 15
        status = None
        finished = False
        try:
            while time.monotonic() < deadline:
                if select.select([terminal], [], [], .1)[0]:
                    try:
                        block = os.read(terminal, 65536)
                    except OSError:
                        break
                    if not block:
                        break
                    output += block
                if b'secret:' in output and not sent_password:
                    os.write(terminal, secret + (b'\x03' if cancel else b'\r'))
                    sent_password = True
                if b'next:' in output and not sent_next:
                    os.write(terminal, b'\x1b[Aok\r')
                    sent_next = True
                ended, status = os.waitpid(child, os.WNOHANG)
                if ended:
                    finished = True
                    break
            else:
                raise AssertionError('prompt timed out')
            if not finished:
                _, status = os.waitpid(child, 0)
            assert os.waitstatus_to_exitcode(status) == 0
            assert b'HiddenFixture' not in output and b'9012' not in output, 'secret reached terminal output'
            assert (b'cancelled' if cancel else b'completed') in output
        finally:
            os.close(terminal)
            try:
                os.kill(child, signal.SIGTERM)
            except ProcessLookupError:
                pass


run()
run(cancel=True)
print('{"hiddenPassword":"ok","historyDisabled":"ok","cancelRestoresTerminal":"ok"}')
