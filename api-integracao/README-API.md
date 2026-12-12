# API de Integração — Secvendas ReJ (Proposta Comercial e Documentos)

Esta API REST permite receber propostas comerciais, fichas cadastrais e documentos (imagens e PDFs) enviados pelo Portal / Proposta Comercial, além de disponibilizar rotas `GET` para outro aplicativo consultar os dados recebidos.

## Como iniciar o servidor localmente

No terminal, dentro de `e:\SECRETARIA_DE_VENDAS\api-integracao`:

```powershell
# Opcional: definir porta e chave de segurança
$env:PORT = "3080"
$env:API_KEY = "sua-chave-secreta"
node server.js
```

## Endpoints disponíveis

- `GET /api/health` — Verifica se a API está ativa.
- `POST /api/proposta-documentos` — Recebe o payload JSON completo (`proposta`, `ficha`, `documentos[]` com `dataUrl` base64), salva o JSON em `recebidos/<id>/proposta.json` e extrai os anexos para `recebidos/<id>/documentos/`.
- `GET /api/propostas` — Lista todas as propostas recebidas.
- `GET /api/propostas/:id` — Retorna os detalhes completos de uma proposta recebida.

## Cabeçalhos de autenticação
Quando `API_KEY` estiver configurada, envie:
- `X-API-Key: sua-chave-secreta` **ou** `Authorization: Bearer sua-chave-secreta`
