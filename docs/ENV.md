# Variáveis de ambiente

Use defaults abaixo como comportamento do código quando variável estiver ausente. “Obrigatória” indica requisito de inicialização ou da integração descrita; segredo não deve ser versionado.

## Servidor

| Variável                        | Obrigatória                  | Padrão                  | Faixa/regra                                                               | Descrição                                                     |
| ------------------------------- | ---------------------------- | ----------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `DATABASE_URL`                  | Sim, para inicializar Prisma | Sem padrão              | URL de conexão PostgreSQL; sem validação de formato na aplicação          | Conexão do backend e dos testes com banco.                    |
| `PG_POOL_IDLE_TIMEOUT_MS`       | Não                          | `300000`                | Inteiro seguro `> 0`; valor inválido usa padrão                           | Tempo ocioso antes de remover uma conexão do pool PostgreSQL. |
| `PG_POOL_CONNECTION_TIMEOUT_MS` | Não                          | `10000`                 | Inteiro seguro `> 0`; valor inválido usa padrão                           | Tempo máximo para estabelecer uma conexão PostgreSQL.         |
| `PORT`                          | Não                          | `3333`                  | Convertida com `Number`; sem validação de faixa na aplicação              | Porta HTTP do backend.                                        |
| `CORS_ORIGINS`                  | Não                          | `http://localhost:5173` | Origens separadas por vírgula; espaços removidos e itens vazios ignorados | Allowlist de origens CORS.                                    |

## Autenticação

| Variável               | Obrigatória           | Padrão     | Faixa/regra                                            | Descrição                                   |
| ---------------------- | --------------------- | ---------- | ------------------------------------------------------ | ------------------------------------------- |
| `JWT_SECRET`           | Sim, na inicialização | Sem padrão | Deve ser não vazia                                     | Segredo usado para assinar/verificar JWT.   |
| `ADMIN_USER`           | Não individualmente   | Sem padrão | Login habilitado somente com usuário e hash não vazios | Usuário administrativo.                     |
| `ADMIN_PASSWORD_HASH`  | Não individualmente   | Sem padrão | Login habilitado somente com usuário e hash não vazios | Hash bcrypt da senha administrativa.        |
| `BARBER_USER`          | Não individualmente   | Sem padrão | Login habilitado somente com usuário e hash não vazios | Usuário do barbeiro.                        |
| `BARBER_PASSWORD_HASH` | Não individualmente   | Sem padrão | Login habilitado somente com usuário e hash não vazios | Hash bcrypt da senha do barbeiro.           |
| `COOKIE_SECURE`        | Não                   | Desativado | Só valor exato `true` ativa atributo Secure            | Define atributo Secure do cookie de sessão. |

## Gemini e identidade

| Variável                   | Obrigatória                           | Padrão     | Faixa/regra                                                                                       | Descrição                                                                                                        |
| -------------------------- | ------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `GEMINI_API_KEY`           | Para chamadas Gemini                  | Sem padrão | Sem validação de formato                                                                          | Chave principal da API Gemini.                                                                                   |
| `GOOGLE_API_KEY`           | Não                                   | Sem padrão | Fallback usado somente quando `GEMINI_API_KEY` está ausente; não recomendado                      | Compatibilidade legada para chave Gemini. Não consta em `.env.example`.                                          |
| `GEMINI_USAGE_LOG_ENABLED` | Não                                   | `true`     | Somente o valor exato `false` desativa                                                            | Emite uma linha JSON por chamada Gemini bem-sucedida com metadados de tokens; não registra conteúdo da mensagem. |
| `GEMINI_HISTORY_TTL_MS`    | Não                                   | `3600000`  | Inteiro seguro `> 0`; valor inválido usa padrão                                                   | Tempo de inatividade antes de descartar o histórico de conversa Gemini.                                          |
| `BARBER_PHONE`             | Sim quando `WHATSAPP_PROVIDER=ycloud` | Sem padrão | Obrigatória e não pode equivaler a `YCLOUD_FROM_NUMBER`; sem faixa própria adicional no validador | Destino de notificações e referência do barbeiro.                                                                |
| `BARBER_NAME`              | Não                                   | Sem padrão | Nome trimado; sem limite explícito                                                                | Nome usado na identidade do barbeiro no prompt.                                                                  |
| `BARBER_ALIASES`           | Não                                   | Sem padrão | Apelidos separados por vírgula; entradas vazias ignoradas                                         | Apelidos aceitos para identificar o barbeiro.                                                                    |

## Webhooks

| Variável                | Obrigatória                           | Padrão     | Faixa/regra                                                                           | Descrição                                                  |
| ----------------------- | ------------------------------------- | ---------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `WEBHOOK_SECRET`        | Para aceitar webhook Evolution        | Sem padrão | Header `x-webhook-secret` deve corresponder exatamente; não validada na inicialização | Segredo do webhook Evolution.                              |
| `YCLOUD_WEBHOOK_SECRET` | Sim quando `WHATSAPP_PROVIDER=ycloud` | Sem padrão | Não vazia; assinatura HMAC-SHA256 com timestamp dentro de cinco minutos               | Segredo usado para validar corpo bruto recebido da YCloud. |

## WhatsApp, YCloud e Evolution

| Variável                                    | Obrigatória                           | Padrão                    | Faixa/regra                                                                                                               | Descrição                                                                                          |
| ------------------------------------------- | ------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `WHATSAPP_PROVIDER`                         | Recomendada explícita em produção     | `evolution` no código     | Somente `evolution` ou `ycloud`; produção define `ycloud` explicitamente                                                  | Seleciona provedor de entrada/saída.                                                               |
| `EVOLUTION_API_KEY`                         | Para envio Evolution                  | Sem padrão                | Sem validação de formato na inicialização                                                                                 | Chave de acesso Evolution.                                                                         |
| `EVOLUTION_API_URL`                         | Não                                   | `http://localhost:8080`   | URL usada como base; sem validação própria                                                                                | Endereço base da API Evolution.                                                                    |
| `EVOLUTION_INSTANCE_NAME`                   | Não                                   | `barbearia`               | Sem validação própria                                                                                                     | Instância Evolution usada no envio.                                                                |
| `YCLOUD_API_KEY`                            | Sim quando `WHATSAPP_PROVIDER=ycloud` | Sem padrão                | Não vazia                                                                                                                 | Chave de API YCloud.                                                                               |
| `YCLOUD_FROM_NUMBER`                        | Sim quando `WHATSAPP_PROVIDER=ycloud` | Sem padrão                | Formato `+` seguido por 8 a 15 dígitos                                                                                    | Número conectado à YCloud.                                                                         |
| `WHATSAPP_ALLOWLIST`                        | Não                                   | Desativada                | Lista separada por vírgula; telefones canonicalizados, 8 a 15 dígitos. Conteúdo não vazio sem entradas válidas causa erro | Allowlist opcional para validação. Ausente ou vazia desativa filtro; não está ativa em produção.   |
| `WHATSAPP_INTERACTIVE_ENABLED`              | Não                                   | `false`                   | Somente o valor exato `true` habilita                                                                                     | Ativa menu inicial, replies interativos e escolha de serviço pelo WhatsApp.                        |
| `INTERACTIVE_DETERMINISTIC_SUMMARY_ENABLED` | Não                                   | `false`                   | Somente o valor exato `true` habilita; depende de `WHATSAPP_INTERACTIVE_ENABLED` e da allowlist interativa                | Prepara e envia o resumo no clique de horário para cliente cadastrado com nome válido, sem Gemini. |
| `WHATSAPP_INTERACTIVE_ALLOWLIST`            | Não                                   | Vazia                     | Lista separada por vírgulas; usa a mesma canonicalização de `WHATSAPP_ALLOWLIST`; ausente ou vazia permite todos          | Restringe menu, dispatcher e envio interativo aos números listados, sem filtrar mensagens comuns.  |
| `WHATSAPP_INTERACTIVE_MENU_TEXT`            | Não                                   | `Olá! Como posso ajudar?` | Texto trimado; vazio usa o padrão                                                                                         | Corpo do menu inicial de três botões.                                                              |

## Escalonamento e rascunho

| Variável                            | Obrigatória | Padrão    | Faixa/regra                                                                                                                                | Descrição                                                             |
| ----------------------------------- | ----------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `ESCALATION_COOLDOWN_MS`            | Não         | `900000`  | Sem faixa global: fluxo Gemini converte com `Number`; aviso YCloud de usuário sem telefone aceita número finito `>= 0`, senão usa fallback | Cooldown entre avisos/escalonamentos.                                 |
| `HUMAN_TAKEOVER_TTL_MS`             | Não         | `1800000` | Número finito `> 0`; valor inválido usa fallback                                                                                           | TTL do takeover humano, deslizante desde última mensagem do barbeiro. |
| `PENDING_BOOKING_TTL_MS`            | Não         | `1800000` | Número finito `> 0`; valor inválido usa fallback                                                                                           | TTL de rascunho de agendamento.                                       |
| `PENDING_BOOKING_REMINDER_DELAY_MS` | Não         | `600000`  | Número finito `> 0`; valor inválido usa fallback                                                                                           | Atraso antes do lembrete de rascunho.                                 |
| `PENDING_BOOKING_SAFETY_SWEEP_MS`   | Não         | `21600000`| `0` desativa; caso contrário, inteiro `>= 60000`                                                                                           | Varredura de segurança do agendador de rascunhos.                     |

## Agendamento e antecedência

| Variável                         | Obrigatória | Padrão | Faixa/regra                                                         | Descrição                                                                           |
| -------------------------------- | ----------- | ------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `MIN_ANTECEDENCIA_MINUTOS`       | Não         | `60`   | Inteiro entre `0` e `1440`; valor inválido interrompe inicialização | Antecedência mínima para criar/alterar agendamento.                                 |
| `OFERTA_FOLGA_MINUTOS`           | Não         | `0`    | Inteiro entre `0` e `120`; valor inválido interrompe inicialização  | Folga adicional somente ao oferecer horários pelo WhatsApp.                         |
| `CONFIRMACAO_TOLERANCIA_MINUTOS` | Não         | `0`    | Inteiro entre `0` e `60`; valor inválido interrompe inicialização   | Tolerância aplicada à confirmação de rascunho, sem alterar criação pelo painel/API. |
| `AVISO_CURTO_PRAZO_MINUTOS`      | Não         | `60`   | Inteiro entre `0` e `1440`; valor inválido interrompe inicialização | Inclui aviso no resumo quando horário está mais próximo que o limite.               |

### Aviso de cancelamento em cima da hora

Quando o cliente desmarca pelo bot (botão ou texto) e falta no máximo o limite abaixo para o horário, o barbeiro recebe em `BARBER_PHONE` o template `aviso_cancelamento_ultima_hora` (`pt_BR`, quatro parâmetros: cliente, serviço(s), horário e minutos restantes). Cancelamento pelo painel e remarcação não geram aviso. Só ligue depois de o template ser aprovado pela YCloud/Meta.

| Variável                              | Obrigatória | Padrão  | Validação                                                           | Uso                                                       |
| ------------------------------------- | ----------- | ------- | ------------------------------------------------------------------- | --------------------------------------------------------- |
| `AVISO_CANCELAMENTO_BARBEIRO_ENABLED` | Não         | `false` | Ativo somente com `true`                                            | Liga o aviso ao barbeiro.                                 |
| `AVISO_CANCELAMENTO_BARBEIRO_MINUTOS` | Não         | `180`   | Inteiro entre `1` e `1440`; valor inválido interrompe inicialização | Antecedência máxima, inclusiva, para o aviso ser enviado. |

## Conclusão automática

| Variável                         | Obrigatória        | Padrão     | Faixa/regra                                                              | Descrição                                                                                     |
| -------------------------------- | ------------------ | ---------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `AUTO_CONCLUSAO_ENABLED`         | Não                | Desativada | Só `true` ou `false`; apenas `true` inicia o scheduler                   | Ativa conclusão automática de agendamentos vinculados a pacotes.                              |
| `AUTO_CONCLUSAO_A_PARTIR_DE`     | Sim quando ativada | Sem padrão | Data local válida `YYYY-MM-DD`; inválida interrompe inicialização        | Limite inferior de data de início dos agendamentos elegíveis.                                 |
| `AUTO_CONCLUSAO_HORA_LOCAL`      | Não                | `6`        | Inteiro entre `0` e `23`; inválido interrompe inicialização              | Hora diária do corte em `America/Sao_Paulo`.                                                  |
| `AUTO_CONCLUSAO_SAFETY_SWEEP_MS` | Não                | `21600000` | `0` desativa; caso contrário, inteiro `>= 60000`                         | Varredura de segurança do scheduler de conclusão automática.                                  |
| `AUTO_CONCLUSAO_INTERVALO_MS`    | Não                | `900000`   | Depreciada e ignorada; não é validada e não causa falha de inicialização | Mantida apenas para compatibilidade de configuração antiga; não define intervalo de execução. |
| `AUTO_CONCLUSAO_LOTE_MAXIMO`     | Não                | `50`       | Inteiro entre `1` e `500`; inválido interrompe inicialização             | Máximo de conclusões por ciclo.                                                               |
| `JANELA_ESTORNO_HORAS`           | Não                | `48`       | Inteiro entre `1` e `720`; inválido interrompe inicialização             | Janela para estornar conclusão automática.                                                    |

## Mídia e áudio

| Variável                           | Obrigatória | Padrão     | Faixa/regra                                                     | Descrição                                                                                                                                                     |
| ---------------------------------- | ----------- | ---------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MEDIA_NOTICE_COOLDOWN_MS`         | Não         | `600000`   | Número finito `>= 0`; inválido usa fallback                     | Intervalo mínimo entre avisos de mídia não textual.                                                                                                           |
| `AVALIACAO_GOOGLE_ENABLED`         | Não         | `false`    | Somente `true` liga                                             | YCloud: imagem/PDF classificado como comprovante Pix (confiança >= 0.85) com agendamento já iniciado hoje envia o link de avaliação, uma vez por cliente/dia. |
| `GOOGLE_REVIEW_URL`                | Não         | vazio      | URL `https` válida; inválida desativa o fluxo                   | Link de avaliação do Google enviado ao cliente.                                                                                                               |
| `COMPROVANTE_MAX_CLASSIFICACOES`   | Não         | `3`        | Inteiro positivo                                                | Máximo de classificações de mídia por telefone na janela; excedido, cai no aviso padrão sem baixar a mídia.                                                   |
| `COMPROVANTE_JANELA_MS`            | Não         | `600000`   | Inteiro positivo (ms)                                           | Janela fixa do orçamento acima.                                                                                                                               |
| `COMPROVANTE_MAX_BYTES`            | Não         | `3000000`  | Inteiro positivo                                                | Tamanho máximo da mídia baixada para classificação. Padrão conservador; o limite do Gemini para `inlineData` não foi verificado.                              |
| `COMPROVANTE_DOWNLOAD_TIMEOUT_MS`  | Não         | `15000`    | Inteiro positivo (ms)                                           | Timeout do download da mídia do comprovante. Independente de `AUDIO_*`.                                                                                       |
| `WHATSAPP_RATE_LIMIT_WINDOW_MS`    | Não         | `60000`    | Inteiro seguro `> 0`; inválido usa fallback                     | Janela do limite de mensagens de texto, em milissegundos.                                                                                                     |
| `WHATSAPP_RATE_LIMIT_MAX_MESSAGES` | Não         | `8`        | Inteiro seguro `> 0`; inválido usa fallback                     | Máximo de mensagens de texto permitido por janela.                                                                                                            |
| `WHATSAPP_RATE_LIMIT_SOFTBLOCK_MS` | Não         | `300000`   | Inteiro seguro `> 0`; inválido usa fallback                     | Duração do silêncio após exceder o limite da janela.                                                                                                          |
| `WHATSAPP_DAILY_MAX_MESSAGES`      | Não         | `80`       | Inteiro seguro `> 0`; inválido usa fallback                     | Teto diário de mensagens por telefone, por dia em `America/Sao_Paulo`.                                                                                        |
| `WHATSAPP_RATE_LIMIT_NOTICE_TEXT`  | Não         | Texto fixo | Texto trimado; vazio usa o padrão                               | Aviso único enviado ao iniciar o softblock.                                                                                                                   |
| `AUDIO_TRANSCRIPTION_ENABLED`      | Não         | Desativada | Só valor exato `true` ativa                                     | Habilita transcrição de áudio recebido.                                                                                                                       |
| `AUDIO_MAX_BYTES`                  | Não         | `600000`   | Número finito `> 0`; inválido usa fallback, sem máximo definido | Limite de bytes do áudio baixado.                                                                                                                             |
| `AUDIO_DOWNLOAD_TIMEOUT_MS`        | Não         | `10000`    | Número finito `> 0`; inválido usa fallback                      | Timeout para download de áudio, em milissegundos.                                                                                                             |
| `AUDIO_TRANSCRIBE_TIMEOUT_MS`      | Não         | `30000`    | Número finito `> 0`; inválido usa fallback                      | Timeout de transcrição, em milissegundos.                                                                                                                     |
| `AUDIO_MAX_CONCURRENCY`            | Não         | `3`        | Número finito `> 0`; inválido usa fallback                      | Máximo de transcrições simultâneas.                                                                                                                           |
| `AUDIO_MAX_QUEUE`                  | Não         | `10`       | Número finito `> 0`; inválido usa fallback                      | Máximo de áudios aguardando processamento.                                                                                                                    |

Os valores numéricos de `AUDIO_*` não têm limite superior e o código não exige inteiros.

## Google Agenda

| Variável                             | Obrigatória           | Padrão     | Faixa/regra                                                                                   | Descrição                                             |
| ------------------------------------ | --------------------- | ---------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `GOOGLE_CALENDAR_SYNC_ENABLED`       | Não                   | Desativada | Só valor exato `true` ativa sincronização                                                     | Ativa espelho unidirecional de agendamentos.          |
| `GOOGLE_SERVICE_ACCOUNT_JSON_BASE64` | Sim quando sync ativa | Sem padrão | Base64 estrito com round-trip; JSON deve conter `client_email` com `@` e `private_key` válida | Credencial da service account codificada em Base64.   |
| `GOOGLE_CALENDAR_ID`                 | Sim quando sync ativa | Sem padrão | Não vazia após trim; sem faixa adicional                                                      | ID da agenda dedicada.                                |
| `GOOGLE_CALENDAR_SAFETY_SWEEP_MS`    | Não                   | `21600000` | `0` desativa; caso contrário, inteiro `>= 60000`                                              | Intervalo da varredura de segurança da outbox Google. |

## Controle e desenvolvimento

| Variável            | Obrigatória         | Padrão                             | Faixa/regra                                                              | Descrição                                                                                                               |
| ------------------- | ------------------- | ---------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `SIMULACAO_WEBHOOK` | Não                 | Desativada                         | Só valor exato `true` ativa                                              | Evolution ignora simulação em `NODE_ENV=production`; caminho YCloud suprime envio quando ativa, sem guarda de produção. |
| `NODE_ENV`          | Não                 | Definido pelo ambiente de execução | Código compara valores exatos `production` e `test`                      | Ajusta comportamento de simulação e repositórios.                                                                       |
| `VITEST`            | Não                 | Ausente fora do Vitest             | Qualquer valor truthy impede carregamento automático de dotenv           | Marcador de execução de testes.                                                                                         |
| `CI`                | Não                 | Ausente fora de CI                 | Valor truthy altera workers/retries e bloqueia `test.only` no Playwright | Modo de execução de CI do Playwright.                                                                                   |
| `E2E_USER`          | Sim para E2E padrão | Sem padrão                         | Deve ser não vazia                                                       | Usuário de login E2E; pode vir de `painel/.env.e2e`.                                                                    |
| `E2E_PASSWORD`      | Sim para E2E padrão | Sem padrão                         | Deve ser não vazia                                                       | Senha de login E2E; pode vir de `painel/.env.e2e`.                                                                      |

## Fila de espera

Exige `WHATSAPP_PROVIDER=ycloud`, fluxo interativo ativo e o template `oferta_fila_espera` aprovado na Meta.

| Variável | Obrigatória | Padrão | Formato | Efeito |
| --- | --- | --- | --- | --- |
| `FILA_ESPERA_ENABLED` | Não | `false` | Ativo somente com `true` | Liga a fila de espera. |
| `FILA_ESPERA_ALLOWLIST` | Não | vazia | Telefones separados por vírgula | Restringe a fila por telefone; vazia vale para todos. |
| `FILA_ESPERA_PRAZO_MINUTOS` | Não | `30` | Inteiro entre `1` e `1440` | Prazo de resposta para vaga em outro dia. |
| `FILA_ESPERA_PRAZO_MESMO_DIA_MINUTOS` | Não | `10` | Inteiro entre `1` e `1440` | Prazo de resposta para vaga no mesmo dia. |
| `FILA_ESPERA_HORA_INICIO` | Não | `8` | Inteiro entre `0` e `23` | Primeira hora de envio, em Brasília. |
| `FILA_ESPERA_HORA_FIM` | Não | `21` | Inteiro entre `1` e `24`, maior que o início | Hora em que os envios param. |

Valor inválido interrompe a inicialização.

## Lembrete diário

Todo dia, no horário configurado, envia um lembrete a cada agendamento ativo do dia seguinte. Exige `WHATSAPP_PROVIDER=ycloud` e o template `lembrete_agendamento_v3` aprovado na Meta (`pt_BR`, três parâmetros: serviço, data e horário; respostas rápidas nesta ordem: Confirmar, Remarcar, Cancelar). O lembrete manual do painel usa o mesmo template para os telefones em que o diário está ativo e o `lembrete_agendamento_v2` nos demais. O botão Cancelar usa `WHATSAPP_INTERACTIVE_ENABLED` e `WHATSAPP_INTERACTIVE_MY_APPOINTMENTS_ENABLED`; sem elas, o cliente é orientado a digitar.

| Variável | Obrigatória | Padrão | Formato | Efeito |
| --- | --- | --- | --- | --- |
| `LEMBRETE_DIARIO_ENABLED` | Não | `false` | Ativo somente com `true` | Liga o lembrete diário. |
| `LEMBRETE_DIARIO_ALLOWLIST` | Não | vazia | Telefones separados por vírgula | Restringe por telefone; vazia vale para todos. |
| `LEMBRETE_DIARIO_HORA` | Não | `21` | Inteiro entre `0` e `23`; valor inválido interrompe a inicialização | Hora do envio, em Brasília. |

Se o servidor reiniciar até uma hora depois do horário, o envio é retomado sem repetir quem já recebeu. Depois disso, os lembretes do dia não são enviados.
