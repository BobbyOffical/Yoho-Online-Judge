import os, subprocess, time, urllib.request, socket

env = dict(os.environ)
env['PATH'] = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'

def port_open(port):
    s = socket.socket()
    s.settimeout(1)
    try:
        s.connect(('127.0.0.1', port))
        return True
    except Exception:
        return False
    finally:
        s.close()

def pids_for(marker):
    out = subprocess.check_output(['ps', '-eo', 'pid,args'], text=True)
    result = []
    for line in out.splitlines():
        parts = line.strip().split(None, 1)
        if len(parts) == 2 and marker in parts[1] and 'ps -eo' not in parts[1]:
            try: result.append(int(parts[0]))
            except ValueError: pass
    return result

if not port_open(5050):
    log = open('/opt/yoho-judge/go-judge.log', 'wb')
    proc = subprocess.Popen(['/opt/yoho-judge/bin/go-judge', '-http-addr', '127.0.0.1:5050', '-dir', '/opt/yoho-judge/cache', '-copy-out-limit', '67108864', '-parallelism', '1', '-pre-fork', '1', '-release'], cwd='/opt/yoho-judge', env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    open('/opt/yoho-judge/gj.pid', 'w').write(str(proc.pid))
    time.sleep(2)

if not port_open(5051):
    jenv = dict(env, YOHO_SANDBOX='http://127.0.0.1:5050', YOHO_JUDGE_PORT='5051', YOHO_JUDGE_HOST='127.0.0.1', YOHO_JUDGE_WORK='/var/lib/yoho-judge/work')
    proc = subprocess.Popen(['/usr/bin/node', '/opt/yoho-oj/src/judge-service.js'], cwd='/opt/yoho-oj', env=jenv, stdin=subprocess.DEVNULL, stdout=open('/opt/yoho-judge/judge-service.log', 'wb'), stderr=subprocess.STDOUT, start_new_session=True)
    open('/opt/yoho-judge/judge-service.pid', 'w').write(str(proc.pid))
    time.sleep(1.5)

if not port_open(3000):
    wenv = dict(env, HOST='0.0.0.0', PORT='3000', YOHO_DATA='/opt/yoho-oj/data', YOHO_JUDGE_URL='http://127.0.0.1:5051/evaluate')
    proc = subprocess.Popen(['/usr/bin/node', '/opt/yoho-oj/src/server.js'], cwd='/opt/yoho-oj', env=wenv, stdin=subprocess.DEVNULL, stdout=open('/opt/yoho-oj/server.log', 'wb'), stderr=subprocess.STDOUT, start_new_session=True)
    open('/opt/yoho-oj/server.pid', 'w').write(str(proc.pid))
    time.sleep(1.5)

for u in ('http://127.0.0.1:5051/health', 'http://127.0.0.1:3000/api/public/health'):
    try:
        r = urllib.request.urlopen(u, timeout=8)
        print(u, r.status, r.read(240).decode())
    except Exception as e:
        print(u, 'ERR', repr(e))
