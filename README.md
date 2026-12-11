# Consumo de Energia

Aplicação web para simular consumo de energia elétrica, estimar custos e comparar aparelhos, com autenticação, persistência por usuário e painel administrativo.

## Demonstração

**Aplicação:** https://consumo-energia-backend.vercel.app (o endereço antigo consumo-energia-2.web.app redireciona para ele)

## Acesso demo

> O acesso de demonstração está **temporariamente indisponível**. A aplicação segue no ar no endereço acima; esta seção será atualizada quando a credencial demo estiver ativa novamente.

O acesso administrativo é interno e não possui credencial pública.

## Capturas de tela

| Entrada | Simulador |
|---|---|
| ![Tela de entrada](docs/screenshots/entrada.png) | ![Simulador de consumo](docs/screenshots/simulador.png) |

## Sobre

Evolução de um projeto acadêmico de cálculo de consumo de energia. O usuário cadastra aparelhos (potência, horas e dias de uso) e a tarifa, e o sistema estima consumo mensal em kWh, custo e projeção anual, com classificação por faixas de consumo.

## Funcionalidades principais

- Cadastro e login de usuários com sessão por cookie HttpOnly.
- Cadastro de aparelhos e tarifa por usuário.
- Estimativa de consumo (kWh), custo mensal e projeção anual.
- Classificação do consumo e destaque do maior consumidor.
- Dados salvos por usuário (um cenário por conta).
- Painel administrativo de gestão de contas.
- Exclusão definitiva da conta pela própria interface.

## Tecnologias

**Frontend:** HTML5, CSS3, JavaScript.

**Backend:** Node.js, Express, JWT.

**Banco de dados:** PostgreSQL (Neon).

**Infraestrutura:** interface e API na Vercel, na mesma origem. Firebase Hosting mantém o redirecionamento do endereço anterior.

## Perfis de acesso

**Usuário (USER):** gerencia a própria simulação e pode excluir a própria conta.

**Administrador (ADMIN):** lista contas e ativa/desativa usuários. Credencial não pública.

## Segurança e privacidade

Senhas com hash scrypt (sal aleatório) e comparação em tempo constante. Nenhum segredo de produção versionado.

Sessão por JWT em cookie HttpOnly/Secure/SameSite. CORS restrito ao domínio do frontend.

Consultas SQL parametrizadas. Saídas do frontend escapadas.

Se o limitador de autenticação ficar indisponível, as rotas de autenticação falham fechadas (503 com `Retry-After`) e o log registra apenas o código de erro do driver do banco, nunca a mensagem, o endereço ou a pilha da exceção.

Sem analytics, rastreamento ou cookies de terceiros (apenas o cookie de sessão).

Termos de Uso e Política de Privacidade disponíveis na aplicação.

## Executando localmente

O backend requer `DATABASE_URL` e `JWT_SECRET`. As variáveis `PORT` e `FRONTEND_URL` são opcionais.

```bash
cd backend
npm install
npm start
```

Frontend: abra `index.html` via um servidor estático local. A URL da API é definida em `auth.js` (`const API`). Ajuste esse valor se necessário.

## Testes

O CI executa testes automatizados das regras de cálculo do frontend e, no backend com PostgreSQL 16, testes de segurança, limitador de autenticação, troca obrigatória de senha e versionamento otimista. Também verifica sintaxe, arquivos essenciais e smoke tests de saúde, rate limit e CORS. A cobertura existente não equivale a uma validação completa de todas as telas em navegadores reais.

## Deploy

**Interface e API (mesma origem):** função serverless Node na Vercel (`https://consumo-energia-backend.vercel.app`). A interface (arquivos da raiz, copiados para `backend/public/` com `node backend/scripts/sync-public.mjs`; o CI confere que as cópias estão iguais) é servida pelo próprio backend. O cookie de sessão é `HttpOnly; Secure; SameSite=Lax` (first-party), o que funciona no Safari, que bloqueia cookies entre domínios; mutações com cookie passam por verificação de `Origin`/`Referer`.

**Endereço antigo:** Firebase Hosting (pasta `redirect/`) apenas redireciona (301) para o endereço acima.

**Banco:** PostgreSQL gerenciado no Neon.

## Frontend no Cloudflare Pages (alternativa histórica, não recomendada)

> Atenção: hospedar a interface em outro domínio que não o da API quebra o login no Safari (cookies de terceiros bloqueados).

O frontend pode ser publicado como site estático no Cloudflare Pages. Essa alternativa não corresponde à configuração atual do repositório, que serve a interface e a API na mesma origem na Vercel.

A interface chama `https://consumo-energia-backend.vercel.app` por URL absoluta. Trocar a hospedagem do frontend exige permitir a nova origem em `FRONTEND_URL` no projeto do backend na Vercel. A alternativa não elimina eventuais inicializações a frio da função serverless.

### Configuração do frontend

| Campo | Valor |
|---|---|
| Diretório raiz | Raiz do repositório |
| Framework | Nenhum |
| Comando de build | Vazio |
| Diretório de publicação | `/` |

Conecte o repositório no Cloudflare Pages e use os valores acima. O domínio gerado deve ser usado na configuração de CORS. Nenhuma publicação ou troca de domínio é feita pelos exemplos deste README.

### CORS durante uma troca de hospedagem

O backend aceita uma origem ou uma lista de origens separadas por vírgula em `FRONTEND_URL`. Durante a transição, configure a origem atual e o domínio realmente criado no Pages:

```text
FRONTEND_URL=https://consumo-energia-2.web.app,https://<projeto>.pages.dev
```

A resposta CORS permite somente as origens configuradas, com suporte aos cookies da sessão. O código atual configura os cookies com `SameSite=Lax; Secure`. Uma publicação em outra origem exige revisão da estratégia de autenticação. Atualize as variáveis do backend na Vercel e faça redeploy antes de validar o login no novo frontend.

Após confirmar o funcionamento, mantenha apenas as origens ainda utilizadas.

## Limitações conhecidas

Sem recuperação de senha automática. Com verificação de e-mail ativa, o cadastro pede só o e-mail; o usuário define nome e senha pelo link recebido. O link vale 24 horas, só pode ser usado uma vez e a conta só é ativada quando a senha é definida. Sem configuração de envio, o cadastro clássico continua disponível.

As rotas de autenticação têm limitação de tentativas persistida em PostgreSQL.

A simulação mantém um único cenário por usuário (sem histórico).

## Avisos específicos

Os cálculos são **estimativas** baseadas na potência nominal informada e na tarifa definida pelo usuário. Não consideram bandeiras tarifárias, impostos nem o histórico real da unidade consumidora, e não substituem a fatura da distribuidora.

## Autor

Enzo Almeida

### Gravação segura do cenário

A leitura inicial não dispara gravação. Se ela falhar, a edição fica bloqueada até uma nova leitura bem-sucedida. Falhas ao salvar ficam visíveis, mantêm o rascunho na tela e oferecem nova tentativa. Os envios são serializados para que uma resposta lenta não grave um cenário anterior por cima de uma edição nova nesta aba. Concorrência entre abas ainda exige controle de versão no servidor.

## Variáveis de ambiente do backend

Somente nomes e comportamento. Os valores ficam no cofre de senhas e nas variáveis do provedor de hospedagem, nunca no repositório.

| Variável | Uso | Padrão no código |
| --- | --- | --- |
| `DATABASE_URL` | Conexão com o PostgreSQL. | Sem padrão |
| `DATABASE_SSL_MODE` | Modo TLS da conexão com o banco. | `verify` em produção, `disable` fora dela |
| `DATABASE_CA_CERT` | Certificado de CA usado quando o modo é `verify`. | Opcional |
| `JWT_SECRET` | Assinatura das sessões. | Sem padrão |
| `FRONTEND_URL` | Origem permitida da interface. | `https://consumo-energia-backend.vercel.app` |
| `NODE_ENV` | Em `production`, aplica as regras de produção. | Não definido |
| `PORT` | Porta do servidor. | Opcional |
| `RATE_LIMIT_PER_MINUTE` | Máximo de tentativas por minuto. | `10` |
| `TRUST_PROXY_HOPS` | Quantidade de proxies confiáveis à frente do servidor. | `0` |
| `BREVO_API_KEY` | Chave do envio transacional; habilita a verificação somente com `MAIL_FROM` e migração 004 validada no banco correto. | Sem padrão |
| `MAIL_FROM` | Remetente verificado no provedor. | Sem padrão |
| `PUBLIC_APP_URL` | Origem HTTPS do link de confirmação. | Primeira origem de `FRONTEND_URL` ou URL padrão da Vercel |
| `CRON_SECRET` | Protege a rota de manutenção chamada pelo cron. | Sem padrão |
