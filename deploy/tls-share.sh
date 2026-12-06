#!/usr/bin/env bash
# Astra и свой VPN (Xray, например REALITY с маскировкой под чужой сайт) на одном порту 443.
# nginx принимает все подключения на 443 и смотрит только на имя сайта в начале TLS (SNI), ничего не расшифровывая:
# адрес Astra → сайт Astra (127.0.0.1:8443), всё остальное → VPN (127.0.0.1:4443). Ссылки VPN менять не нужно.
# Реальный адрес клиента передаётся обоим по PROXY protocol (лимиты и журналы Astra видят настоящие IP).
#
#   sudo bash /opt/sozvon/deploy/tls-share.sh on [--service xray] [--config /путь/xray.json]
#                                                  включить (служба VPN и её конфиг находятся сами)
#   sudo bash /opt/sozvon/deploy/tls-share.sh status   что сейчас слушает 443 / 8443 / 4443
#   sudo bash /opt/sozvon/deploy/tls-share.sh off      вернуть 443 только Astra (VPN будет остановлен)
#
# Конфиг VPN правится так: вход на 443 → 127.0.0.1:4443 + acceptProxyProtocol (оригинал: ФАЙЛ.sozvon-orig).
# Если панель провайдера перезапишет конфиг, при следующем запуске службы VPN правка повторится сама
# (systemd drop-in с ExecStartPre). deploy/update.sh и install.sh этот режим учитывают (TLS_SHARE=1 в env).
# Служебные команды: apply (из update.sh/install.sh), patch-xray (из ExecStartPre службы VPN).
set -Eeuo pipefail

APP_DIR=${APP_DIR:-/opt/sozvon}
ENV_FILE=${SOZVON_ENV_FILE:-/etc/sozvon.env}
NGINX_SITE=${NGINX_SITE:-/etc/nginx/sites-available/sozvon.conf}
STREAM_CONF=${TLS_SHARE_STREAM_CONF:-/etc/nginx/modules-enabled/90-sozvon-tls-share.conf}
SYSTEMD_DIR=${TLS_SHARE_SYSTEMD_DIR:-/etc/systemd/system}
PUBLIC_PORT=${TLS_SHARE_PORT:-443}
SITE_PORT=${TLS_SHARE_SITE_PORT:-8443}   # сайт Astra внутри сервера
VPN_PORT=${TLS_SHARE_VPN_PORT:-4443}     # VPN внутри сервера
DROPIN_NAME=50-sozvon-tls-share.conf

B=$'\e[1m'; G=$'\e[32m'; R=$'\e[31m'; Y=$'\e[33m'; Z=$'\e[0m'
ok() { printf '  %s✓%s %s\n' "$G" "$Z" "$*"; }
info() { printf '  · %s\n' "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$Z" "$*" >&2; }
die() { printf '%s✗ %s%s\n' "$R" "$*" "$Z" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
have_systemd() { [ -d /run/systemd/system ] && have systemctl; }
env_get() { [ -f "$ENV_FILE" ] || return 0; sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }
env_set() {
  local key=$1 val=$2 esc
  touch "$ENV_FILE"
  if grep -q "^$key=" "$ENV_FILE"; then
    esc=$(printf '%s' "$val" | sed 's/[\\|&]/\\&/g')
    sed -i "s|^$key=.*|$key=$esc|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$val" >>"$ENV_FILE"
  fi
}

# Конфиг Xray из строки запуска службы: «xray run -config ФАЙЛ» / «-c ФАЙЛ» / «-config=ФАЙЛ»
detect_config() {
  have_systemd || return 0
  systemctl show -p ExecStart --value "$1.service" 2>/dev/null \
    | grep -oE '(^|[[:space:]])-(c|config)[ =][^ ;]+' | head -n 1 | sed -E 's/^[[:space:]]*-(c|config)[ =]//'
}

# Правка конфига Xray. Печатает: changed | ok (уже как надо) | none (нет входа на 443). Пишет атомарно, права сохраняет.
patch_xray_file() {
  python3 - "$1" "$PUBLIC_PORT" "$VPN_PORT" <<'PY'
import json, os, shutil, sys, tempfile
path, public, inner = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
with open(path, encoding='utf-8') as f:
    conf = json.load(f)
changed = found = False
for ib in conf.get('inbounds') or []:
    try:
        port = int(str(ib.get('port', '')).strip())
    except ValueError:
        continue
    listen = str(ib.get('listen') or '')
    if port == public or (port == inner and listen == '127.0.0.1'):
        found = True
        stream = ib.setdefault('streamSettings', {})
        sockopt = stream.setdefault('sockopt', {})
        if listen != '127.0.0.1' or port != inner or sockopt.get('acceptProxyProtocol') is not True:
            ib['listen'], ib['port'] = '127.0.0.1', inner
            sockopt['acceptProxyProtocol'] = True
            changed = True
if not found:
    print('none'); sys.exit(0)
if changed:
    orig = path + '.sozvon-orig'
    if not os.path.exists(orig):
        shutil.copy2(path, orig)
    st = os.stat(path)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path) or '.', prefix='.sozvon-')
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(conf, f, ensure_ascii=False, indent=2)
        f.write('\n')
    os.chmod(tmp, st.st_mode & 0o7777)
    try:
        os.chown(tmp, st.st_uid, st.st_gid)
    except PermissionError:
        pass
    os.replace(tmp, path)
print('changed' if changed else 'ok')
PY
}

ensure_stream_module() {
  # подключён модуль: …/modules-enabled/50-mod-stream.conf (не «.conf.removed» после apt remove)
  if ls /etc/nginx/modules-enabled/ 2>/dev/null | grep -qE 'mod-stream\.conf$'; then return 0; fi
  # собран с stream статически: ровно «--with-stream» (не «--with-stream=dynamic» и не «--with-stream_ssl_…»)
  if nginx -V 2>&1 | tr ' ' '\n' | grep -qx -- '--with-stream'; then return 0; fi
  have apt-get || die "У nginx нет модуля stream (нужен пакет libnginx-mod-stream)"
  info "Ставлю модуль nginx stream (libnginx-mod-stream)…"
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q libnginx-mod-stream >/dev/null \
    || { apt-get update -q >/dev/null 2>&1; DEBIAN_FRONTEND=noninteractive apt-get install -y -q libnginx-mod-stream >/dev/null; } \
    || die "Не удалось поставить libnginx-mod-stream"
  ok "Модуль nginx stream установлен"
}

write_stream_conf() {
  local domain=$1 l6="" tmp
  [ -f /proc/net/if_inet6 ] && l6="        listen [::]:$PUBLIC_PORT;"
  tmp=$(mktemp "$(dirname "$STREAM_CONF")/.sozvon.XXXXXX")
  cat >"$tmp" <<EOF
# Astra: общий порт $PUBLIC_PORT для сайта Astra и VPN (deploy/tls-share.sh). Файл перезаписывается — не правьте.
# Решение по имени сайта в TLS (SNI), без расшифровки: $domain → Astra, остальное → VPN.
stream {
    map \$ssl_preread_server_name \$sozvon_tls_share_backend {
        $domain 127.0.0.1:$SITE_PORT;
        default 127.0.0.1:$VPN_PORT;
    }
    server {
        listen $PUBLIC_PORT;
$l6
        ssl_preread on;
        proxy_pass \$sozvon_tls_share_backend;
        proxy_protocol on;
        proxy_connect_timeout 5s;
        proxy_timeout 1h;
    }
}
EOF
  chmod 0644 "$tmp"
  if [ -f "$STREAM_CONF" ] && cmp -s "$tmp" "$STREAM_CONF"; then rm -f "$tmp"; return 1; fi
  mv -f "$tmp" "$STREAM_CONF"
  return 0
}

write_dropin() {
  local svc=$1 dir tmp
  dir="$SYSTEMD_DIR/$svc.service.d"
  install -d -m 0755 "$dir"
  tmp=$(mktemp "$dir/.sozvon.XXXXXX")
  cat >"$tmp" <<EOF
# Astra: VPN на 127.0.0.1:$VPN_PORT, порт $PUBLIC_PORT делится с сайтом Astra (deploy/tls-share.sh).
# Если конфиг VPN перезапишут (панель провайдера), правка повторяется при каждом запуске службы.
[Service]
# «+» — от root, даже если служба работает от другого пользователя; «-» — ошибка правки не мешает запуску VPN
ExecStartPre=-+/bin/bash $APP_DIR/deploy/tls-share.sh patch-xray
EOF
  chmod 0644 "$tmp"
  if [ -f "$dir/$DROPIN_NAME" ] && cmp -s "$tmp" "$dir/$DROPIN_NAME"; then rm -f "$tmp"; return 1; fi
  mv -f "$tmp" "$dir/$DROPIN_NAME"
  have_systemd && systemctl daemon-reload
  return 0
}

listening() { ss -Htlnp 2>/dev/null | awk -v p=":$1\$" '$4 ~ p {print $4, $6}'; }

# ------------------------------------------------------------------ команды
cmd_patch_xray() {   # ExecStartPre службы VPN: тихо и без ошибок, если режим выключен
  [ "$(env_get TLS_SHARE)" = 1 ] || return 0
  local conf
  conf=$(env_get TLS_SHARE_XRAY_CONF)
  [ -n "$conf" ] && [ -f "$conf" ] || return 0
  local r
  r=$(patch_xray_file "$conf") || { echo "tls-share: не удалось разобрать $conf" >&2; return 0; }
  [ "$r" = changed ] && echo "tls-share: $conf — VPN перенесён на 127.0.0.1:$VPN_PORT (порт $PUBLIC_PORT у nginx)"
  return 0
}

cmd_apply() {   # из update.sh / install.sh: привести всё к режиму TLS_SHARE=1 (без перезапуска nginx)
  [ "$(env_get TLS_SHARE)" = 1 ] || return 0
  local domain svc conf r
  domain=$(env_get SOZVON_DOMAIN)
  svc=$(env_get TLS_SHARE_SERVICE)
  conf=$(env_get TLS_SHARE_XRAY_CONF)
  [ -n "$domain" ] || die "TLS_SHARE: в $ENV_FILE нет SOZVON_DOMAIN"
  ensure_stream_module
  write_stream_conf "$domain" && ok "nginx: порт $PUBLIC_PORT общий — $domain → Astra, остальное → VPN"
  if [ -n "$svc" ]; then
    write_dropin "$svc" && ok "Служба $svc: правка конфига при каждом запуске"
    if [ -n "$conf" ] && [ -f "$conf" ]; then
      r=$(patch_xray_file "$conf")
      if [ "$r" = changed ] && have_systemd; then
        systemctl restart "$svc.service" && ok "VPN ($svc) перенесён на 127.0.0.1:$VPN_PORT"
      fi
    fi
  fi
}

cmd_on() {
  local svc="" conf="" domain r
  while [ $# -gt 0 ]; do
    case "$1" in
      --service) svc=${2:-}; shift ;;
      --service=*) svc=${1#*=} ;;
      --config) conf=${2:-}; shift ;;
      --config=*) conf=${1#*=} ;;
      *) die "Неизвестный параметр: $1" ;;
    esac
    shift
  done
  [ -f "$NGINX_SITE" ] || die "Astra не установлена (нет $NGINX_SITE). Сначала: sudo bash $APP_DIR/deploy/install.sh"
  domain=$(env_get SOZVON_DOMAIN)
  [ -n "$domain" ] || die "В $ENV_FILE нет SOZVON_DOMAIN — запустите deploy/install.sh"
  have python3 || die "Нужен python3 (apt-get install -y python3)"
  echo "${B}Astra и VPN на одном порту $PUBLIC_PORT${Z}"

  if [ -z "$svc" ]; then
    for s in xray x-ui marzban; do
      if have_systemd && systemctl cat "$s.service" >/dev/null 2>&1; then svc=$s; break; fi
    done
    [ -n "$svc" ] || die "Не нашёл службу VPN. Укажите: --service ИМЯ (например xray)"
  fi
  [ -n "$conf" ] || conf=$(detect_config "$svc")
  [ -n "$conf" ] || die "Не нашёл конфиг Xray у службы $svc. Укажите: --config /путь/к/config.json"
  [ -f "$conf" ] || die "Нет файла $conf"
  info "VPN: служба $svc, конфиг $conf"

  # проверка до изменений: есть ли что переносить
  r=$(python3 - "$conf" "$PUBLIC_PORT" "$VPN_PORT" <<'PY'
import json, sys
c = json.load(open(sys.argv[1], encoding='utf-8'))
ports = {int(sys.argv[2]), int(sys.argv[3])}
ok = [ib for ib in c.get('inbounds') or [] if str(ib.get('port', '')).strip().isdigit() and int(ib['port']) in ports]
print('yes' if ok else 'no')
PY
) || die "Не удалось прочитать $conf (это JSON-конфиг Xray?)"
  [ "$r" = yes ] || die "В $conf нет входа VPN на порту $PUBLIC_PORT — делить нечего"

  env_set TLS_SHARE 1
  env_set TLS_SHARE_SERVICE "$svc"
  env_set TLS_SHARE_XRAY_CONF "$conf"

  # 1) VPN уходит с 443 на 127.0.0.1:4443  2) nginx занимает 443 и делит его  3) сайт Astra — на 127.0.0.1:8443
  ensure_stream_module
  write_dropin "$svc" || true
  r=$(patch_xray_file "$conf")
  [ "$r" = changed ] && ok "Конфиг VPN: вход $PUBLIC_PORT → 127.0.0.1:$VPN_PORT (оригинал: $conf.sozvon-orig)"
  systemctl restart "$svc.service" || die "VPN ($svc) не запустился: journalctl -u $svc -n 30"
  write_stream_conf "$domain" || true
  ok "nginx: порт $PUBLIC_PORT общий — $domain → Astra, остальное → VPN"
  SOZVON_NGINX_NO_RELOAD=1 bash "$APP_DIR/deploy/update.sh" --nginx || die "Не удалось перерисовать конфиг сайта"
  nginx -t -q 2>/dev/null || { nginx -t || true; die "nginx -t: ошибка в конфигурации"; }
  systemctl enable -q nginx
  systemctl restart nginx || die "nginx не запустился: journalctl -u nginx -n 30"
  sleep 1
  cmd_status
  local code
  code=$(curl -sS --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$domain:$PUBLIC_PORT:127.0.0.1" "https://$domain/api/config" 2>/dev/null || true)
  if [ "$code" = 200 ]; then ok "Сайт Astra отвечает через общий порт: https://$domain"
  else warn "Сайт Astra через порт $PUBLIC_PORT не ответил (HTTP ${code:-нет ответа}). Журнал: journalctl -u nginx -n 30"
  fi
  echo
  echo "Готово. Проверьте VPN на телефоне/ПК — ссылки остаются прежними."
  echo "Вернуть как было (443 только Astra, VPN остановится):  sudo bash $APP_DIR/deploy/tls-share.sh off"
}

cmd_off() {
  local svc conf
  svc=$(env_get TLS_SHARE_SERVICE)
  conf=$(env_get TLS_SHARE_XRAY_CONF)
  env_set TLS_SHARE 0
  rm -f "$STREAM_CONF"
  if [ -n "$svc" ]; then
    rm -f "$SYSTEMD_DIR/$svc.service.d/$DROPIN_NAME"
    rmdir "$SYSTEMD_DIR/$svc.service.d" 2>/dev/null || true
    have_systemd && systemctl daemon-reload
    if [ -n "$conf" ] && [ -f "$conf.sozvon-orig" ]; then
      cp -p "$conf.sozvon-orig" "$conf" && ok "Конфиг VPN возвращён: $conf"
    fi
    # VPN снова хочет 443 — вдвоём с Astra на одном порту без деления нельзя
    systemctl disable --now "$svc.service" 2>/dev/null && warn "VPN ($svc) остановлен: порт $PUBLIC_PORT снова только у Astra"
  fi
  SOZVON_NGINX_NO_RELOAD=1 bash "$APP_DIR/deploy/update.sh" --nginx || true
  systemctl restart nginx && ok "nginx: сайт Astra снова прямо на порту $PUBLIC_PORT"
}

cmd_status() {
  local mode
  mode=$(env_get TLS_SHARE)
  if [ "$mode" = 1 ]; then echo "Режим: общий порт $PUBLIC_PORT (Astra + VPN «$(env_get TLS_SHARE_SERVICE)»)"
  else echo "Режим: порт $PUBLIC_PORT только у Astra"; fi
  local p l
  for p in "$PUBLIC_PORT" "$SITE_PORT" "$VPN_PORT"; do
    l=$(listening "$p")
    printf '  :%-5s %s\n' "$p" "${l:-никто не слушает}"
  done
}

[ "$(id -u)" -eq 0 ] || die "Запустите от root: sudo bash $0 ${*:-status}"
cmd=${1:-status}
[ $# -gt 0 ] && shift
case "$cmd" in
  on) cmd_on "$@" ;;
  off) cmd_off ;;
  status) cmd_status ;;
  apply) cmd_apply ;;
  patch-xray) cmd_patch_xray ;;
  -h|--help|help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//' ;;
  *) die "Неизвестная команда: $cmd (on | off | status)" ;;
esac
