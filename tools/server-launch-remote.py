import subprocess, time, os, urllib.request, json
# Temporary robust permanent start: ensure go-judge + adapter are running detached
env=dict(os.environ); env['PATH']='/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
def alive(port):
    import socket
    s=socket.socket(); s.settimeout(1)
    try: s.connect(('127.0.0.1',port)); return True
    except Exception: return False
    finally: s.close()
# Only touch our own processes
if not alive(5050):
    p=subprocess.Popen(['/opt/yoho-judge/bin/go-judge','-http-addr','127.0.0.1:5050','-dir','/opt/yoho-judge/cache','-copy-out-limit','67108864','-parallelism','1','-pre-fork','1','-release'],cwd='/opt/yoho-judge',env=env,stdout=open('/opt/yoho-judge/go-judge.log','wb'),stderr=subprocess.STDOUT,start_new_session=True)
    open('/opt/yoho-judge/gj.pid','w').write(str(p.pid)); time.sleep(2)
if not alive(5051):
    p=subprocess.Popen(['/usr/bin/node','/opt/yoho-oj/src/judge-service.js'],cwd='/opt/yoho-oj',env=dict(env,YOHO_SANDBOX='http://127.0.0.1:5050',YOHO_JUDGE_PORT='5051',YOHO_JUDGE_WORK='/var/lib/yoho-judge/work'),stdout=open('/opt/yoho-judge/judge-service.log','wb'),stderr=subprocess.STDOUT,start_new_session=True)
    open('/opt/yoho-judge/judge-service.pid','w').write(str(p.pid)); time.sleep(1.5)
print('sandbox',alive(5050),'adapter',alive(5051))
print(urllib.request.urlopen('http://127.0.0.1:5051/health',timeout=8).read().decode())
