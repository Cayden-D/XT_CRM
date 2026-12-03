"""Exercise real interactive handover against the parent test's isolated API/database."""
import os
from pathlib import Path
import pty
import select
import signal
import sys
import time

root = Path(__file__).resolve().parents[1]
old_id, email, workspace = sys.argv[1:4]
secret = 'CliHiddenFixture-2026'
answers = [
    ('请输入原管理员序号', '1'),
    ('原账号降权后的业务角色序号', '1'),
    ('新系统管理员登录邮箱', email),
    ('新管理员显示名称', '独立脚本管理员'),
    ('新密码（至少12位', secret),
    ('再次输入新密码', secret),
    ('输入“更换管理员”确认', '更换管理员'),
]
child, terminal = pty.fork()
if child == 0:
    os.chdir(root)
    os.execv(str(root / 'node_modules/.bin/tsx'), ['tsx', 'scripts/replace-admin.ts', '--from', old_id, '--admin-workspace', workspace])
output, cursor, index = b'', 0, 0
status = None
finished = False
try:
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        if select.select([terminal], [], [], .1)[0]:
            try:
                block = os.read(terminal, 65536)
            except OSError:
                break
            if not block:
                break
            output += block
        if index < len(answers):
            label, answer = answers[index]
            found = output.find(label.encode(), cursor)
            if found >= 0:
                cursor = found + len(label.encode())
                os.write(terminal, answer.encode() + b'\r')
                index += 1
        ended, status = os.waitpid(child, os.WNOHANG)
        if ended:
            finished = True
            break
    else:
        raise AssertionError('interactive handover timed out')
    if not finished:
        _, status = os.waitpid(child, 0)
    assert os.waitstatus_to_exitcode(status) == 0, 'interactive handover failed'
    assert index == len(answers)
    assert '管理员交接完成'.encode() in output
    assert b'CliHiddenFixture' not in output and secret.encode() not in output, 'password leaked to terminal'
    print('{"interactiveHandover":"ok","passwordNotEchoed":"ok","confirmation":"ok"}')
finally:
    os.close(terminal)
    try:
        os.kill(child, signal.SIGTERM)
    except ProcessLookupError:
        pass
