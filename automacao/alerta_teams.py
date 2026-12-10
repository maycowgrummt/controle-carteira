"""Lembrete no Teams dos pedidos atrasados e em análise.

Roda no GitHub Actions (.github/workflows/lembrete-teams.yml) aos 7 e 37 minutos de cada hora, das 8h às 18h,
de segunda a sexta, e envia um lembrete por faixa de 2 horas (8h, 10h, 12h, 14h, 16h, 18h). Se o GitHub descartar
uma execução, a seguinte cobre.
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


def ler_doc(projeto, caminho, token, opcional=False):
    st, r = http(f"https://firestore.googleapis.com/v1/projects/{projeto}/databases/(default)/documents/{caminho}", token=token)
    if st == 404 or (opcional and st == 403):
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


def faixa(agora):
    """Início da faixa de 2 horas (8h, 10h, ... 18h) em que o horário cai."""
    return agora.replace(hour=agora.hour - (agora.hour % 2), minute=0, second=0, microsecond=0)


def faixa_ja_enviada(inicio):
    """Vê no GitHub se outra execução agendada desta faixa já terminou com sucesso (e portanto já enviou)."""
    repo, token, eu = os.environ.get("GITHUB_REPOSITORY"), os.environ.get("GITHUB_TOKEN"), os.environ.get("GITHUB_RUN_ID")
    if not repo or not token:
        return False
    desde = inicio.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    url = (f"https://api.github.com/repos/{repo}/actions/workflows/lembrete-teams.yml/runs"
           f"?event=schedule&status=success&created=%3E%3D{desde}&per_page=20")
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            runs = json.loads(r.read().decode("utf-8")).get("workflow_runs", [])
    except Exception as e:  # sem resposta do GitHub: melhor enviar do que ficar sem lembrete
        print(f"Não consegui consultar as execuções anteriores ({e}). Envio mesmo assim.")
        return False
    return any(str(r.get("id")) != str(eu) for r in runs)


def main():
    agora = datetime.now(fuso_brasilia())
    forcar = os.environ.get("FORCAR", "").lower() in ("1", "true", "sim")
    # O agendamento do GitHub pode atrasar alguns minutos: vale até 18h59.
    if not forcar and (agora.weekday() > 4 or not 8 <= agora.hour <= 18):
        print(f"Fora do horário ({agora:%a %H:%M}). Nada a enviar.")
        return

    if not forcar and faixa_ja_enviada(faixa(agora)):
        print(f"O lembrete da faixa das {faixa(agora):%Hh} já foi enviado. Nada a fazer.")
        return

    usuario, senha = os.environ.get("ROBO_USUARIO", "").strip(), os.environ.get("ROBO_SENHA", "")
    if not usuario or not senha:
        sys.exit("Faltam os segredos ROBO_USUARIO e ROBO_SENHA no repositório.")
    api_key, projeto, dominio = config_firebase()
    email = usuario if "@" in usuario else f"{usuario.lower()}@{dominio}"
    token = entrar(api_key, email, senha)

    # O link fica em config/alertasLink (só admin e robô leem). Se ainda não existir, vale o antigo em config/alertas.
    link = ler_doc(projeto, "config/alertasLink", token, opcional=True)
    if link is not None:
        webhook = valor(link.get("webhook")) or ""
    else:
        cfg = ler_doc(projeto, "config/alertas", token) or {}
        webhook = valor(cfg.get("webhook")) or ""
    if not webhook:
        print("Lembretes desligados (sem link do Workflow)." if link is not None
              else "Sem link do Workflow: lembretes desligados, ou o robô sem acesso ao config/alertasLink (confira ehRobo no firestore.rules).")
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
