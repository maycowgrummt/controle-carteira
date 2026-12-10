"""Lembrete no Teams dos pedidos atrasados e em análise.

Roda no GitHub Actions (.github/workflows/lembrete-teams.yml) a cada 2 horas, de segunda a sexta, das 8h às 18h.
O site monta o cartão a cada carga das planilhas e grava em alertas/resumo. Este script só:
  1. entra no Firebase com o usuário do robô (perfil Consulta, criado no site);
  2. lê o cartão (alertas/resumo) e o link do Workflow do Teams (config/alertas);
  3. coloca a hora do envio, avisa se os dados não são de hoje e manda para o Workflow.

Segredos do repositório (Settings > Secrets and variables > Actions):
  ROBO_USUARIO  login do usuário do robô no site (ex.: robo.alertas)
  ROBO_SENHA    senha desse usuário

Só usa a biblioteca padrão do Python.
"""
import json
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent


def fuso_brasilia():
    try:
        from zoneinfo import ZoneInfo
        return ZoneInfo("America/Sao_Paulo")
    except Exception:
        return timezone(timedelta(hours=-3))


def config_firebase():
    """Lê apiKey, projectId e o domínio de e-mail do js/config.js, para não repetir aqui."""
    txt = (RAIZ / "js" / "config.js").read_text(encoding="utf-8")
    pega = lambda nome: re.search(nome + r'\s*[:=]\s*"([^"]+)"', txt).group(1)
    return pega("apiKey"), pega("projectId"), pega("EMAIL_DOMAIN")


def http(url, dados=None, token=None):
    cab = {"Content-Type": "application/json"}
    if token:
        cab["Authorization"] = "Bearer " + token
    corpo = json.dumps(dados).encode("utf-8") if dados is not None else None
    req = urllib.request.Request(url, data=corpo, headers=cab, method="POST" if corpo else "GET")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            txt = r.read().decode("utf-8")
            return r.status, (json.loads(txt) if txt.strip().startswith(("{", "[")) else txt)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")


def entrar(api_key, email, senha):
    st, r = http(f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={api_key}",
                 {"email": email, "password": senha, "returnSecureToken": True})
    if st != 200:
        sys.exit(f"Não consegui entrar com o usuário do robô ({email}): {r}")
    return r["idToken"]


def ler_doc(projeto, caminho, token):
    st, r = http(f"https://firestore.googleapis.com/v1/projects/{projeto}/databases/(default)/documents/{caminho}", token=token)
    if st == 404:
        return None
    if st != 200:
        sys.exit(f"Não consegui ler {caminho}: {r}")
    return r.get("fields", {})


def valor(campo):
    """Converte um campo do Firestore REST para Python (só os tipos usados aqui)."""
    if campo is None:
        return None
    if "stringValue" in campo:
        return campo["stringValue"]
    if "arrayValue" in campo:
        return [valor(v) for v in campo["arrayValue"].get("values", [])]
    if "mapValue" in campo:
        return {k: valor(v) for k, v in campo["mapValue"].get("fields", {}).items()}
    for tipo in ("integerValue", "doubleValue", "booleanValue"):
        if tipo in campo:
            return campo[tipo]
    return None


def main():
    agora = datetime.now(fuso_brasilia())
    forcar = os.environ.get("FORCAR", "").lower() in ("1", "true", "sim")
    # O agendamento do GitHub pode atrasar alguns minutos: vale até 18h59.
    if not forcar and (agora.weekday() > 4 or not 8 <= agora.hour <= 18):
        print(f"Fora do horário ({agora:%a %H:%M}). Nada a enviar.")
        return

    usuario, senha = os.environ.get("ROBO_USUARIO", "").strip(), os.environ.get("ROBO_SENHA", "")
    if not usuario or not senha:
        sys.exit("Faltam os segredos ROBO_USUARIO e ROBO_SENHA no repositório.")
    api_key, projeto, dominio = config_firebase()
    email = usuario if "@" in usuario else f"{usuario.lower()}@{dominio}"
    token = entrar(api_key, email, senha)

    cfg = ler_doc(projeto, "config/alertas", token) or {}
    webhook = valor(cfg.get("webhook")) or ""
    if not webhook:
        print("Lembretes desligados (sem link do Workflow em config/alertas).")
        return

    resumo = ler_doc(projeto, "alertas/resumo", token)
    if not resumo or not valor(resumo.get("cartao")):
        print("Ainda não há cartão: carregue as planilhas no site uma vez.")
        return

    dia = valor(resumo.get("dia")) or ""
    hoje = agora.strftime("%Y-%m-%d")
    aviso = "" if dia == hoje else " · ⚠️ as planilhas de hoje ainda não foram carregadas"
    texto = valor(resumo["cartao"]).replace("{{HORA}}", agora.strftime("%H:%M")).replace("{{AVISO}}", aviso)
    cartao = json.loads(texto)

    corpo = {"type": "message", "attachments": [{"contentType": "application/vnd.microsoft.card.adaptive", "content": cartao}]}
    st, r = http(webhook, corpo)
    if st not in (200, 202):
        sys.exit(f"O Teams não aceitou o cartão (HTTP {st}): {r}")
    print(f"Lembrete enviado às {agora:%H:%M} com os dados de {dia}.")


if __name__ == "__main__":
    main()
