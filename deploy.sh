#!/bin/bash
# Deploy the demo to saizul.com/voice-demo/ on the VPS (ssh alias "vps").
#   ./deploy.sh            static files only
#   ./deploy.sh --nginx    also install/refresh the nginx location block (backup first, nginx -t, reload)
#   ./deploy.sh --tts      also refresh the Bangla TTS service (server/tts_server.py + systemd unit)
#   ./deploy.sh --n8n      also rebuild + import the n8n workflow (needs ~/Sites/work/n8n-demos/deploy_n8n.sh)
set -euo pipefail
cd "$(dirname "$0")"
DEST=/home/saizul-com/htdocs/saizul.com/voice-demo
cp n8n/sample_data.json web/assets/sample-data.json
V=$(date +%Y%m%d%H%M)
TMP=$(mktemp -d)
rsync -a --exclude '__mock.js' --exclude '.DS_Store' web/ "$TMP/voice-demo/"
sed -i '' "s/?v=[0-9a-z]*\"/?v=$V\"/g" "$TMP/voice-demo/index.html"
tar czf "$TMP/vd.tgz" -C "$TMP" voice-demo
ssh vps 'cat > /tmp/vd.tgz' < "$TMP/vd.tgz"
ssh vps "sudo -n sh -c 'rm -rf /tmp/vd && mkdir /tmp/vd && tar xzf /tmp/vd.tgz -C /tmp/vd && rm -rf $DEST.new && mv /tmp/vd/voice-demo $DEST.new && chown -R saizul-com:saizul-com $DEST.new && rm -rf $DEST.old && { [ -d $DEST ] && mv $DEST $DEST.old || true; } && mv $DEST.new $DEST && rm -rf $DEST.old /tmp/vd /tmp/vd.tgz'"
rm -rf "$TMP"
echo "static files deployed (v=$V)"

for arg in "$@"; do case "$arg" in
--nginx)
  ssh vps 'cat > /tmp/vd-nginx.conf' < server/nginx-voice-demo.conf
  ssh vps 'sudo -n python3 - <<"PY"
import re, shutil, subprocess, time
p = "/etc/nginx/sites-enabled/saizul.com.conf"
s = open(p).read()
shutil.copy(p, "/root/saizul.com.conf.bak-voice-" + time.strftime("%Y%m%d%H%M%S"))
snip = open("/tmp/vd-nginx.conf").read()
s = re.sub(r"  # ---- Bangla voice agent demo.*?# ---- end voice demo ----\n", "", s, flags=re.S)
anchor = "  location / {\n    proxy_pass http://127.0.0.1:8080;"
assert s.count(anchor) == 1, "anchor not unique"
s = s.replace(anchor, snip + "\n" + anchor)
open(p, "w").write(s)
r = subprocess.run(["nginx", "-t"], capture_output=True, text=True)
print(r.stderr.strip().splitlines()[-1])
if r.returncode == 0:
    subprocess.run(["systemctl", "reload", "nginx"], check=True); print("nginx reloaded")
else:
    raise SystemExit("nginx -t failed: restore the backup in /root")
PY'
  ;;
--tts)
  ssh vps 'cat > /opt/voice-tts/tts_server.py' < server/tts_server.py
  ssh vps 'cat > /tmp/voice-tts.service' < server/voice-tts.service
  ssh vps 'sudo -n sh -c "mv /tmp/voice-tts.service /etc/systemd/system/voice-tts.service && systemctl daemon-reload && systemctl restart voice-tts" && sleep 3 && systemctl is-active voice-tts'
  ;;
--n8n)
  python3 n8n/build_workflow.py
  T=$(mktemp -d); cp n8n/voice-agent-workflow.json "$T/szVoiceAgentBn01.json"
  ~/Sites/work/n8n-demos/deploy_n8n.sh "$T" | tail -1; rm -rf "$T"
  ;;
esac; done
