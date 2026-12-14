# DocWallet escondido — SmartBots (rodada 3, draft)

Cliente inerte em `notarizex-ai/netlify/functions/lib/docwallet-hidden.js`
(+ teste em `__tests__/`). Nada importa ainda; flag OFF, zero rede desligado.
Sem colisao com Seu Direito #47 (`kapso-webhook.js`, `seu-direito-whatsapp.js`)
nem #46 (router/template MyDataMed): so arquivos novos.

## Contrato (backend #41 rodada 3)
`workspace_ref` = empresa cliente do SmartBots (isolamento estrito: quota,
documentos e idempotencia por empresa) + `workspace_limits` do plano;
402 `service_quota {scope,metric,limit,used,workspace_ref,period}`;
`GET /usage?workspace_ref=`; ICP exige `pdf_base64`; webhook
`signature.completed` HMAC + dedupe `eventId` persistente.

## Limites/workspace/mes
Fundador R$99 e completo R$149: 200 docs / 20 eletronicas / 5 ICP.
Excedente: pacote +10 ICP R$9,90 ou upgrade (a definir na ligacao).

## Guardrails
Nunca no widget publico nem no chat sem auth — so painel/backend autenticado,
workspace/plano da sessao. SEM acoplamento ao Kapso/WhatsApp: este cliente nao
envia mensagem; link de assinatura pelo canal existente, decisao separada
(Kapso segue a regra vigente do Henrique).

## Envs (so nomes, server-only)
`DOCWALLET_HIDDEN_ENABLED=false`, `DOCWALLET_BASE_URL`, `DOCWALLET_API_KEY`,
`DOCWALLET_WEBHOOK_SECRET`.

## Testes
`node --test notarizex-ai/netlify/functions/lib/__tests__/docwallet-hidden.test.js`: 4/4.

## Merge-ready?
Codigo: sim (arquivos novos, inerte). Ligar: NAO — falta rota autenticada no
painel, backend #41, chave/webhook, tabela dedupe/mapa assinatura->empresa,
staging 1 empresa piloto.
