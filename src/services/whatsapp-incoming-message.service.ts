import { randomUUID } from 'node:crypto';
import { formatInTimeZone } from 'date-fns-tz';
import {
    buscarClientePorTelefoneVariantes,
    calcularDiasDisponiveisInterativos,
    calcularHorariosDiaInterativo,
    classificarMidiaComprovante,
    escalarParaHumano,
    obterEstadoEscalonamento,
    processarMensagemWhatsapp,
    revalidarHorarioInterativo,
    sendWhatsAppText,
    tentarResumoDeterministicoInterativo,
    transcreverAudio,
} from './gemini.service';
import { reservarAvaliacaoDoDia } from '../repositories/agendamento.repository';
import {
    ehComprovanteConfiavel,
    MIME_TYPES_COMPROVANTE,
} from './comprovante-midia';
import {
    getAvaliacaoGoogleConfig,
    getComprovanteConfig,
    MENSAGEM_COMPROVANTE_NEUTRA,
    montarMensagemAvaliacaoGoogle,
} from '../whatsapp/avaliacao-google-config';
import { EstadoEscalonamento } from '@prisma/client';
import { IncomingWhatsAppMessage } from '../whatsapp/types';
import {
    getEscalationStateRepository,
    type IncomingMessageRateLimitDecision,
} from '../repositories/escalation-state.repository';
import { getPendingAgendamentoRepository } from '../repositories/pending-agendamento.repository';
import { describeSafeError } from '../whatsapp/audio-error';
import { getAudioConfig } from '../whatsapp/audio-config';
import {
    AUDIO_TRANSCRIPTION_MIME_TYPES,
    compareAudioSha256,
    downloadYCloudMedia,
    normalizeAudioMimeType,
} from '../whatsapp/ycloud-media-download';
import { AudioLimiter, AudioQueueFullError } from '../whatsapp/audio-limiter';
import { runExclusive } from '../utils/phone-queue';
import { carregarIdentidadeBarbeiro } from '../utils/barbeiro-identidade';
import { detectarPedidoHumano } from '../utils/pedido-humano';
import { normalizarTelefone } from '../utils/telefone';
import { ehConfirmacaoInequivoca } from '../utils/confirmacao-cliente';
import { TIME_ZONE } from './horario-funcionamento';
import { parseWhatsAppRateLimitConfig } from '../whatsapp/whatsapp-rate-limit-config';
import {
    getWhatsAppInteractiveMenuText,
    isInteractiveDeterministicSummaryEnabled,
    isInteractiveMyAppointmentsAtivoPara,
    isInteractiveRescheduleAtivoPara,
    interactiveAtivoPara,
    isFilaEsperaAtivaPara,
    type WhatsAppInteractiveDecision,
} from '../whatsapp/config';
import * as servicoRepository from '../repositories/servico.repository';
import { sendWhatsAppInteractive } from '../whatsapp/whatsapp-outbound.service';
import {
    agendamentoDaTroca,
    decodeInteractiveAction,
    encodeInteractiveAction,
    isAppointmentAction,
    isWaitlistAction,
    selecaoDeTroca,
    type DecodedInteractiveAction,
} from '../whatsapp/interactive-ids';
import { somarPrecos } from '../utils/servico-adicional';
import { interpretarDataDigitada } from '../whatsapp/interactive-date-parser';
import { chaveDataEmBrasilia } from '../utils/dia-semana';
import {
    INTERACTIVE_ASK_DATE_TEXT,
    INTERACTIVE_DAY_LIST_BUTTON,
    INTERACTIVE_DAY_LIST_SECTION,
    INTERACTIVE_DAY_LOOKAHEAD,
    INTERACTIVE_DAY_PAGE_SIZE,
    INTERACTIVE_DIRECT_LIST_MAX_DAYS,
    INTERACTIVE_DIRECT_LIST_MAX_SLOTS,
    INTERACTIVE_INVALID_DATE_TEXT,
    INTERACTIVE_MORE_DAYS_TITLE,
    INTERACTIVE_MORE_SLOTS_TITLE,
    INTERACTIVE_NEAREST_DAYS_LIMIT,
    INTERACTIVE_NO_AVAILABLE_DAYS_TEXT,
    INTERACTIVE_NO_MORE_DAYS_TEXT,
    INTERACTIVE_PAST_DATE_TEXT,
    INTERACTIVE_OTHER_DAY_DESCRIPTION,
    INTERACTIVE_OTHER_DAY_TITLE,
    INTERACTIVE_PERIOD_LIST_PROMPT,
    INTERACTIVE_PERIOD_TITLES,
    INTERACTIVE_SLOT_LIST_BUTTON,
    INTERACTIVE_SLOT_LIST_PROMPT,
    INTERACTIVE_SLOT_LIST_SECTION,
    INTERACTIVE_SLOT_LOAD_FAILED_TEXT,
    INTERACTIVE_SLOT_PAGE_SIZE,
    INTERACTIVE_SLOT_UNAVAILABLE_TEXT,
    INTERACTIVE_SLOT_VALIDATION_FAILED_TEXT,
    INTERACTIVE_STALE_DAY_TEXT,
    INTERACTIVE_STALE_SLOT_TEXT,
    RESCHEDULE_REFUSED_TEXT,
    WAITLIST_FAILED_TEXT,
    WAITLIST_ROW_DESCRIPTION,
    WAITLIST_ROW_TITLE,
} from '../whatsapp/interactive-booking-constants';
import { detectarSaudacaoPura } from '../whatsapp/interactive-greeting';
import { normalizarSemAcentos } from '../utils/nome-cliente';
import {
    getInteractiveFlowStateStore,
    ttlConfigurado,
} from './interactive-flow-state.store';
import type { GeminiUsageContext } from './gemini-usage';
import {
    entrarNaFila,
    enviarDiasLotados,
    oferecerFila,
    processarAcaoFila,
    processarNomeDaFila,
    tentarAceitePorTexto,
} from './fila-espera-atendimento.service';
import {
    confirmarTroca,
    enviarMeusHorarios,
    perguntarTroca,
    processarAcaoMeusHorarios,
    validarTroca,
} from './interactive-my-appointments.service';

const MAX_MESSAGE_LENGTH = 500;
const URL_PATTERN = /(https?:\/\/|www\.)/i;
const JAILBREAK_PATTERN =
    /\b(ignore|system\s*prompt|instru[çc][aã]o|dan|jailbreak|bypass|prompt|base64)\b/i;
const MEDIA_NOTICE =
    'Olá! No momento só consigo entender mensagens escritas. Pode me enviar sua dúvida por texto?';
const AUDIO_FAILURE_NOTICE =
    'Não consegui entender seu áudio. Pode me enviar sua dúvida por texto?';
const DEFAULT_MEDIA_NOTICE_COOLDOWN_MS = 10 * 60 * 1000;
const AUDIO_MAX_FAILURE_REASON = 'texto_longo_demais' as const;
const INTERACTIVE_MENU_COOLDOWN_MS = 5 * 60_000;
const INTERACTIVE_MENU_BODY = 'Escolha o serviço desejado:';
const INTERACTIVE_OTHER_SERVICE_TEXT =
    'Escreva qual serviço você deseja, e eu verifico para você.';
const INTERACTIVE_UNAVAILABLE_TEXT =
    "Essa opção não está mais disponível. Escreva o que você precisa ou mande 'oi' para ver o menu.";
const NO_SERVICES_TEXT =
    'No momento não há serviços disponíveis. Escreva o que você precisa para continuar.';
const SERVICE_NOT_AVAILABLE_TEXT =
    'Esse serviço não está mais disponível. Escolha outro serviço:';
const INTERACTIVE_MENU_SENT_AT = new Map<string, number>();
// Data que o cliente pediu antes de escolher o serviço ("tem vaga hoje?").
// Em memória, como o restante do estado interativo; expira com o mesmo TTL.
const INTERACTIVE_DATA_PENDENTE = new Map<
    string,
    { data: string; em: number }
>();
type InteractivePeriod = 'm' | 't' | 'n';
type InteractivePagePeriod = InteractivePeriod | 'a';
type HorariosDiaInterativo = Awaited<
    ReturnType<typeof calcularHorariosDiaInterativo>
>;
type AudioFailureReason =
    | 'invalid_url'
    | 'http_error'
    | 'too_large'
    | 'timeout'
    | 'network'
    | 'empty'
    | 'unsupported_format'
    | 'transcription_empty'
    | 'transcription_unintelligible'
    | 'invalid_response'
    | 'rate_limited'
    | 'error'
    | 'queue_full'
    | typeof AUDIO_MAX_FAILURE_REASON;

interface BlockDecision {
    blocked: boolean;
    reason?: string;
    response?: string;
}

function evaluateIncomingMessage(message: string): BlockDecision {
    if (message.length > MAX_MESSAGE_LENGTH) {
        return {
            blocked: true,
            reason: 'mensagem muito longa',
            response: 'Mensagem muito longa. Por favor, seja mais breve.',
        };
    }

    if (URL_PATTERN.test(message)) {
        return {
            blocked: true,
            reason: 'mensagem com link',
            response: 'Não consigo processar links. Posso agendar um horário?',
        };
    }

    if (JAILBREAK_PATTERN.test(message)) {
        return {
            blocked: true,
            reason: 'padrão suspeito de jailbreak',
            response:
                'Só posso ajudar com agendamentos. Quer marcar um horário?',
        };
    }

    return { blocked: false };
}

function mascararTelefone(phone: string): string {
    return `${'*'.repeat(Math.max(0, phone.length - 4))}${phone.slice(-4)}`;
}

function temConteudo(text: string): boolean {
    const normalized = text
        .normalize('NFKC')
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
        .replace(/\s+/gu, ' ')
        .trim();
    return /[\p{L}\p{N}]/u.test(normalized);
}

function getMediaNoticeCooldownMs(): number {
    const configured = Number(
        process.env.MEDIA_NOTICE_COOLDOWN_MS ??
            DEFAULT_MEDIA_NOTICE_COOLDOWN_MS,
    );
    return Number.isFinite(configured) && configured >= 0
        ? configured
        : DEFAULT_MEDIA_NOTICE_COOLDOWN_MS;
}

function truncarCaracteres(value: string, maxLength: number): string {
    return Array.from(value).slice(0, maxLength).join('');
}

function truncarNomeComReticencias(value: string, maxLength: number): string {
    const caracteres = Array.from(value);
    if (caracteres.length <= maxLength) {
        return value;
    }

    const prefixo = caracteres.slice(0, maxLength - 1).join('');
    const limitePalavra = prefixo.lastIndexOf(' ');
    const nome = limitePalavra > 0 ? prefixo.slice(0, limitePalavra) : prefixo;
    return `${nome.trimEnd()}…`;
}

function formatarDataDaLista(data: string): string {
    const date = new Date(`${data}T12:00:00-03:00`);
    const partes = new Intl.DateTimeFormat('pt-BR', {
        timeZone: TIME_ZONE,
        weekday: 'short',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
    }).formatToParts(date);
    const weekday = partes.find((parte) => parte.type === 'weekday')?.value;
    const dia = partes.find((parte) => parte.type === 'day')?.value;
    const mes = partes.find((parte) => parte.type === 'month')?.value;
    const ano = partes.find((parte) => parte.type === 'year')?.value;
    return `${weekday?.charAt(0).toLocaleUpperCase('pt-BR')}${weekday?.slice(1)} ${dia}/${mes}/${ano}`;
}

function formatarDataParaHandoff(data: string): string {
    const date = new Date(`${data}T12:00:00-03:00`);
    const partes = new Intl.DateTimeFormat('pt-BR', {
        timeZone: TIME_ZONE,
        weekday: 'long',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
    }).formatToParts(date);
    const weekday = partes.find((parte) => parte.type === 'weekday')?.value;
    const dia = partes.find((parte) => parte.type === 'day')?.value;
    const mes = partes.find((parte) => parte.type === 'month')?.value;
    const ano = partes.find((parte) => parte.type === 'year')?.value;
    return `${dia}/${mes}/${ano} (${weekday?.toLocaleLowerCase('pt-BR')})`;
}

function montarTituloBotaoHumano(): string {
    const identidade = carregarIdentidadeBarbeiro();
    const aliasesConfigurados = (process.env.BARBER_ALIASES ?? '')
        .split(',')
        .map((alias) => alias.trim())
        .filter(Boolean);
    const nomes = identidade
        ? [identidade.nome, ...aliasesConfigurados, ...identidade.nomesAceitos]
        : aliasesConfigurados.length > 0
          ? aliasesConfigurados
          : ['Léo'];
    const nome = nomes.find(
        (candidate) => Array.from(`Falar com o ${candidate}`).length <= 20,
    );
    return nome ? `Falar com o ${nome}` : 'Falar com o barbeiro';
}

function menuInicial(): {
    type: 'buttons';
    body: string;
    buttons: Array<{ id: string; title: string }>;
} {
    return {
        type: 'buttons',
        body: getWhatsAppInteractiveMenuText(),
        buttons: [
            {
                id: encodeInteractiveAction({
                    type: 'menu',
                    action: 'agendar',
                }),
                title: 'Agendar',
            },
            {
                id: encodeInteractiveAction({ type: 'menu', action: 'meus' }),
                title: 'Meus horários',
            },
            {
                id: encodeInteractiveAction({
                    type: 'menu',
                    action: 'humano',
                }),
                title: montarTituloBotaoHumano(),
            },
        ],
    };
}

function menuEnviadoRecentemente(phone: string, agora: number): boolean {
    for (const [cachedPhone, sentAt] of INTERACTIVE_MENU_SENT_AT) {
        if (agora - sentAt >= INTERACTIVE_MENU_COOLDOWN_MS) {
            INTERACTIVE_MENU_SENT_AT.delete(cachedPhone);
        }
    }

    const enviadoEm = INTERACTIVE_MENU_SENT_AT.get(phone);
    if (enviadoEm === undefined) {
        return false;
    }
    if (agora - enviadoEm < INTERACTIVE_MENU_COOLDOWN_MS) {
        return true;
    }
    INTERACTIVE_MENU_SENT_AT.delete(phone);
    return false;
}

type ServicoDaLista = Awaited<
    ReturnType<typeof servicoRepository.listarTodos>
>[number];

interface LinhaServico {
    id: string;
    title: string;
    description: string;
}

function montarLinhaServico(servico: ServicoDaLista): LinhaServico {
    const preco =
        servico.preco === null
            ? 'a consultar'
            : new Intl.NumberFormat('pt-BR', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
              }).format(Number(servico.preco));
    const title = truncarNomeComReticencias(servico.nome, 24);
    const description =
        title === servico.nome
            ? `R$ ${preco} · ${servico.duracaoMinutos} min`
            : truncarCaracteres(servico.nome, 72);
    return {
        id: encodeInteractiveAction({
            type: 'service',
            serviceId: servico.id,
        }),
        title,
        description,
    };
}

async function enviarListaDeServicos(
    phone: string,
    body: string,
    servicos: ServicoDaLista[],
    linhasExtras: LinhaServico[] = [],
): Promise<void> {
    const vagas = 10 - linhasExtras.length;
    const incluirOutro = servicos.length > vagas;
    const rows = servicos
        .slice(0, incluirOutro ? vagas - 1 : vagas)
        .map(montarLinhaServico);
    rows.push(...linhasExtras);

    if (incluirOutro) {
        rows.push({
            id: encodeInteractiveAction({ type: 'menu', action: 'outro' }),
            title: 'Outro serviço',
            description: 'Escreva qual serviço você procura',
        });
    }

    await sendWhatsAppInteractive(phone, {
        type: 'list',
        body,
        buttonLabel: 'Ver serviços',
        sectionTitle: 'Serviços',
        rows,
    });
}

async function enviarListaServicos(
    phone: string,
    aviso?: string,
): Promise<void> {
    getInteractiveFlowStateStore().clear(phone);
    INTERACTIVE_DATA_PENDENTE.delete(phone);
    const servicos = await servicoRepository.listarTodos();
    if (servicos.length === 0) {
        await sendWhatsAppText(phone, aviso ?? NO_SERVICES_TEXT);
        return;
    }

    const { adicional, principais } = separarOpcoesComAdicional(servicos);
    const linhasExtras: LinhaServico[] =
        adicional && principais.length > 0
            ? [
                  {
                      id: encodeInteractiveAction({
                          type: 'menu',
                          action: 'sobrancelha',
                      }),
                      title: truncarNomeComReticencias(
                          `Serviços + ${adicional.nome.toLocaleLowerCase('pt-BR')}`,
                          24,
                      ),
                      description: 'Feitos juntos, sem tempo extra',
                  },
              ]
            : [];

    await enviarListaDeServicos(
        phone,
        aviso ?? INTERACTIVE_MENU_BODY,
        servicos,
        linhasExtras,
    );
}

function limparEscolhaEmAndamento(phone: string): void {
    getInteractiveFlowStateStore().clear(phone);
    INTERACTIVE_DATA_PENDENTE.delete(phone);
}

function lerDataPendente(phone: string): string | null {
    const pendente = INTERACTIVE_DATA_PENDENTE.get(phone);
    if (!pendente || Date.now() - pendente.em >= ttlConfigurado()) {
        return null;
    }
    return pendente.data;
}

function consumirDataPendente(phone: string): string | null {
    const data = lerDataPendente(phone);
    INTERACTIVE_DATA_PENDENTE.delete(phone);
    return data;
}

/**
 * Envia a lista de serviços no lugar da pergunta do Gemini ("qual serviço?")
 * e, se a data pedida for válida, guarda-a para o clique ir direto aos
 * horários daquele dia. Data inválida ou passada: lista sem data.
 */
async function enviarListaServicosParaConsulta(
    phone: string,
    data: string | null,
    dataIndefinida = false,
): Promise<void> {
    const hoje = chaveDataEmBrasilia(new Date());
    // "Tem vaga?" depois de "tem vaga sexta?" continua falando de sexta.
    // Lida antes do envio, que apaga a data pendente.
    const pedida =
        data ?? (dataIndefinida ? null : lerDataPendente(phone));
    const dataValida =
        pedida !== null &&
        /^\d{4}-\d{2}-\d{2}$/.test(pedida) &&
        pedida >= hoje
            ? pedida
            : null;
    const quando =
        dataValida === null
            ? null
            : dataValida === hoje
              ? 'hoje'
              : dataValida.split('-').reverse().slice(0, 2).join('/');
    await enviarListaServicos(
        phone,
        quando === null
            ? 'Para ver os horários, escolha o serviço:'
            : `Para ver os horários de ${quando}, escolha o serviço:`,
    );
    // Depois do envio: enviarListaServicos apaga qualquer data pendente anterior.
    if (dataValida !== null) {
        INTERACTIVE_DATA_PENDENTE.set(phone, {
            data: dataValida,
            em: Date.now(),
        });
    }
}

function separarOpcoesComAdicional(servicos: ServicoDaLista[]) {
    const adicional = servicos.find((servico) => servico.ehAdicional);
    const principais = servicos.filter(
        (servico) => servico.aceitaAdicional && !servico.ehAdicional,
    );
    return { adicional, principais };
}

async function enviarListaComAdicional(phone: string): Promise<void> {
    getInteractiveFlowStateStore().clear(phone);
    const { adicional, principais } = separarOpcoesComAdicional(
        await servicoRepository.listarTodos(),
    );
    if (!adicional || principais.length === 0) {
        await enviarListaServicos(phone);
        return;
    }

    await enviarListaDeServicos(
        phone,
        `Escolha o serviço com ${adicional.nome.toLocaleLowerCase('pt-BR')}:`,
        principais.map((principal) => ({
            ...principal,
            id: `${principal.id}.${adicional.id}`,
            preco: somarPrecos(principal.preco, adicional),
        })),
    );
}

async function processarRespostaInterativa(
    phone: string,
    message: IncomingWhatsAppMessage,
    usageContext: GeminiUsageContext,
): Promise<void> {
    const reply = message.interactiveReply;
    const action = decodeInteractiveAction(reply?.replyId);
    if (!action) {
        console.info('[WEBHOOK] interactive_reply_opcao_invalida', {
            tipo: reply?.replyType ?? 'unknown',
            quantidade: 1,
        });
        await sendWhatsAppText(phone, INTERACTIVE_UNAVAILABLE_TEXT);
        return;
    }

    await processarAcaoInterativa(phone, message, action, usageContext);
}

/**
 * Barreira única da troca de horário: toda lista, clique ou atalho com seleção
 * de troca passa por aqui. Para agendamento novo, devolve true sem consultar nada.
 * Devolve false depois de já ter respondido ao cliente.
 */
async function trocaPermitida(
    phone: string,
    selecao: string,
): Promise<boolean> {
    const agendamentoId = agendamentoDaTroca(selecao);
    if (!agendamentoId) {
        return true;
    }
    INTERACTIVE_DATA_PENDENTE.delete(phone);
    if (!isInteractiveRescheduleAtivoPara(phone)) {
        getInteractiveFlowStateStore().clear(phone);
        await sendWhatsAppText(phone, INTERACTIVE_UNAVAILABLE_TEXT);
        return false;
    }
    return validarTroca(phone, agendamentoId);
}

async function processarConfirmacaoTroca(
    phone: string,
    action: Extract<DecodedInteractiveAction, { type: 'reschedule-confirm' }>,
): Promise<void> {
    if (!isInteractiveRescheduleAtivoPara(phone)) {
        await sendWhatsAppText(phone, INTERACTIVE_UNAVAILABLE_TEXT);
        return;
    }
    if ((await confirmarTroca(phone, action)) !== 'recusado') {
        return;
    }
    await sendWhatsAppText(phone, RESCHEDULE_REFUSED_TEXT);
    const data = `${action.to.slice(0, 4)}-${action.to.slice(4, 6)}-${action.to.slice(6, 8)}`;
    const disponibilidade = await calcularHorariosDiaInterativo(
        selecaoDeTroca(action.appointmentId),
        data,
    );
    await mostrarHorariosDia(phone, disponibilidade, undefined, 0, false);
}

async function processarAcaoInterativa(
    phone: string,
    message: IncomingWhatsAppMessage,
    action: DecodedInteractiveAction,
    usageContext: GeminiUsageContext,
): Promise<void> {
    if (isAppointmentAction(action)) {
        // Flag desligada: botões já enviados deixam de agir.
        if (!isInteractiveMyAppointmentsAtivoPara(phone)) {
            await sendWhatsAppText(phone, INTERACTIVE_UNAVAILABLE_TEXT);
            return;
        }
        limparEscolhaEmAndamento(phone);
        if (action.type === 'reschedule-start') {
            await processarAcaoInterativa(
                phone,
                message,
                {
                    type: 'service',
                    serviceId: selecaoDeTroca(action.appointmentId),
                },
                usageContext,
            );
            return;
        }
        if (action.type === 'reschedule-confirm') {
            await processarConfirmacaoTroca(phone, action);
            return;
        }
        await processarAcaoMeusHorarios(phone, action);
        return;
    }

    if (
        'serviceId' in action &&
        !(await trocaPermitida(phone, action.serviceId))
    ) {
        return;
    }

    if (isWaitlistAction(action)) {
        INTERACTIVE_DATA_PENDENTE.delete(phone);
        if ((await processarAcaoFila(phone, action)) === 'respondido') {
            return;
        }
        // O dia não está mais lotado: segue para o agendamento normal.
        if (action.type === 'waitlist-days') {
            await atualizarListaDias(phone, action.serviceId);
        } else if ('date' in action) {
            await mostrarHorariosDia(
                phone,
                await calcularHorariosDiaInterativo(
                    action.serviceId,
                    `${action.date.slice(0, 4)}-${action.date.slice(4, 6)}-${action.date.slice(6, 8)}`,
                ),
            );
        }
        return;
    }

    if (action.type === 'service') {
        const dataPendente = consumirDataPendente(phone);
        if (dataPendente) {
            const disponibilidade = await calcularHorariosDiaInterativo(
                action.serviceId,
                dataPendente,
            );
            await mostrarHorariosDia(phone, disponibilidade);
            return;
        }
        await atualizarListaDias(phone, action.serviceId);
        return;
    }

    if (action.type === 'other-date') {
        getInteractiveFlowStateStore().set(phone, {
            serviceId: action.serviceId,
            etapa: 'data_digitada',
        });
        await sendWhatsAppText(phone, INTERACTIVE_ASK_DATE_TEXT);
        return;
    }

    if (action.type === 'days-more') {
        try {
            const data = `${action.date.slice(0, 4)}-${action.date.slice(4, 6)}-${action.date.slice(6, 8)}`;
            const disponibilidade = await buscarPaginaDias(
                phone,
                action.serviceId,
                data,
            );
            if (!disponibilidade.servico) {
                await enviarListaServicos(phone, SERVICE_NOT_AVAILABLE_TEXT);
                return;
            }
            if (disponibilidade.dias.length === 0) {
                await sendWhatsAppText(phone, INTERACTIVE_NO_MORE_DAYS_TEXT);
                await atualizarListaDias(phone, action.serviceId);
                return;
            }
            await enviarListaDias(
                phone,
                disponibilidade.servico,
                disponibilidade,
            );
        } catch {
            await sendWhatsAppText(phone, INTERACTIVE_SLOT_LOAD_FAILED_TEXT);
        }
        return;
    }

    if (action.type === 'day') {
        const data = `${action.date.slice(0, 4)}-${action.date.slice(4, 6)}-${action.date.slice(6, 8)}`;
        const disponibilidade = await calcularHorariosDiaInterativo(
            action.serviceId,
            data,
        );
        await mostrarHorariosDia(phone, disponibilidade);
        return;
    }

    if (action.type === 'period' || action.type === 'more') {
        const data = `${action.date.slice(0, 4)}-${action.date.slice(4, 6)}-${action.date.slice(6, 8)}`;
        const disponibilidade = await calcularHorariosDiaInterativo(
            action.serviceId,
            data,
        );
        if (action.type === 'period') {
            await mostrarHorariosDia(phone, disponibilidade, action.period);
            return;
        }
        const selecionados = filtrarHorariosPorPeriodo(
            disponibilidade.horarios,
            action.period,
        );
        if (
            disponibilidade.status === 'snapshot_indisponivel' ||
            !disponibilidade.servico ||
            disponibilidade.horarios.length === 0 ||
            selecionados.length === 0
        ) {
            await mostrarHorariosDia(phone, disponibilidade);
            return;
        }
        if (
            action.offset === 0 ||
            action.offset >= selecionados.length ||
            action.offset % INTERACTIVE_SLOT_PAGE_SIZE !== 0
        ) {
            await sendWhatsAppText(phone, INTERACTIVE_UNAVAILABLE_TEXT);
            return;
        }
        await mostrarHorariosDia(
            phone,
            disponibilidade,
            action.period,
            action.offset,
        );
        return;
    }

    if (action.type === 'slot') {
        const data = `${action.dateTime.slice(0, 4)}-${action.dateTime.slice(4, 6)}-${action.dateTime.slice(6, 8)}`;
        const horario = `${action.dateTime.slice(8, 10)}:${action.dateTime.slice(10, 12)}`;
        const disponibilidade = await revalidarHorarioInterativo(
            action.serviceId,
            data,
            horario,
        );
        if (disponibilidade.status === 'snapshot_indisponivel') {
            await sendWhatsAppText(phone, INTERACTIVE_SLOT_LOAD_FAILED_TEXT);
            return;
        }
        if (disponibilidade.resultadoValidacao === 'erro') {
            await sendWhatsAppText(
                phone,
                INTERACTIVE_SLOT_VALIDATION_FAILED_TEXT,
            );
            await mostrarHorariosDia(
                phone,
                disponibilidade,
                undefined,
                0,
                false,
            );
            return;
        }
        if (disponibilidade.resultadoValidacao === 'indisponivel') {
            await sendWhatsAppText(
                phone,
                disponibilidade.motivo === 'conflito'
                    ? INTERACTIVE_STALE_SLOT_TEXT
                    : INTERACTIVE_SLOT_UNAVAILABLE_TEXT,
            );
            await mostrarHorariosDia(
                phone,
                disponibilidade,
                undefined,
                0,
                false,
            );
            return;
        }
        if (!disponibilidade.servico) {
            await enviarListaServicos(phone, SERVICE_NOT_AVAILABLE_TEXT);
            return;
        }

        const agendamentoId = agendamentoDaTroca(action.serviceId);
        if (agendamentoId) {
            await perguntarTroca(phone, agendamentoId, data, horario);
            return;
        }

        getInteractiveFlowStateStore().clear(phone);
        const textoHandoff = `Quero agendar: ${disponibilidade.servico.nome} no dia ${formatarDataParaHandoff(data)} às ${horario}`;
        if (isInteractiveDeterministicSummaryEnabled()) {
            const resumoEnviado = await tentarResumoDeterministicoInterativo({
                phone,
                messageId: message.messageId,
                servicoId: disponibilidade.servico.id,
                data,
                horario,
                textoHandoff,
            });
            if (resumoEnviado) {
                return;
            }
        }

        await processarTextoDeCliente(
            phone,
            textoHandoff,
            message.messageId,
            usageContext,
            true,
            disponibilidade.servico.id,
        );
        return;
    }

    if (action.type !== 'menu') {
        return;
    }

    switch (action.action) {
        case 'agendar':
            await enviarListaServicos(phone);
            return;
        case 'meus':
            if (isInteractiveMyAppointmentsAtivoPara(phone)) {
                limparEscolhaEmAndamento(phone);
                await enviarMeusHorarios(phone);
                return;
            }
            await processarTextoDeCliente(
                phone,
                'Quero ver meus horários agendados',
                message.messageId,
                usageContext,
                true,
            );
            return;
        case 'humano':
            console.info('[WEBHOOK] Pedido de atendimento humano escalonado', {
                origem: 'prefiltro',
            });
            await escalarParaHumano(phone, 'palavra_chave');
            return;
        case 'outro':
            getInteractiveFlowStateStore().clear(phone);
            await sendWhatsAppText(phone, INTERACTIVE_OTHER_SERVICE_TEXT);
            return;
        case 'sobrancelha':
            await enviarListaComAdicional(phone);
            return;
    }
}

function buscarPaginaDias(
    phone: string,
    servicoId: string,
    aPartirDe?: string,
): ReturnType<typeof calcularDiasDisponiveisInterativos> {
    return calcularDiasDisponiveisInterativos(servicoId, undefined, {
        limite: INTERACTIVE_DAY_LOOKAHEAD,
        ...(aPartirDe === undefined ? {} : { aPartirDe }),
        ...(isFilaEsperaAtivaPara(phone) ? { incluirLotados: true } : {}),
    });
}

async function enviarListaDias(
    phone: string,
    servico: NonNullable<
        Awaited<ReturnType<typeof servicoRepository.buscarPorId>>
    >,
    dados?: Awaited<ReturnType<typeof calcularDiasDisponiveisInterativos>>,
    aviso?: string,
): Promise<void> {
    const disponibilidade = 
        dados ?? (await buscarPaginaDias(phone, servico.id));
    if (disponibilidade.mensagemBloqueioTotal) {
        getInteractiveFlowStateStore().clear(phone);
        await sendWhatsAppText(phone, disponibilidade.mensagemBloqueioTotal);
        return;
    }
    const diasLotados = disponibilidade.diasLotados ?? [];
    if (disponibilidade.dias.length === 0 && diasLotados.length > 0) {
        await enviarDiasLotados(
            phone,
            servico.id,
            diasLotados,
            INTERACTIVE_NO_AVAILABLE_DAYS_TEXT,
        );
        return;
    }
    if (disponibilidade.dias.length === 0) {
        getInteractiveFlowStateStore().clear(phone);
        await sendWhatsAppText(phone, INTERACTIVE_NO_AVAILABLE_DAYS_TEXT);
        return;
    }

    // Até 9 dias cabem com "Outro dia"; com mais, 8 dias + "Mais dias" + "Outro dia" (10 rows).
    // A linha da fila de espera, quando há dia lotado, ocupa o lugar de um dia.
    const linhasDaFila = diasLotados.length > 0 ? 1 : 0;
    const temMais =
        disponibilidade.dias.length >
        INTERACTIVE_DIRECT_LIST_MAX_DAYS - linhasDaFila;
    const diasVisiveis = temMais
        ? disponibilidade.dias.slice(0, INTERACTIVE_DAY_PAGE_SIZE - linhasDaFila)
        : disponibilidade.dias;
    const rows = diasVisiveis.map((dia) => ({
        id: encodeInteractiveAction({
            type: 'day',
            serviceId: servico.id,
            date: dia.data.replaceAll('-', ''),
        }),
        title: formatarDataDaLista(dia.data),
        description:
            dia.quantidadeHorarios === 1
                ? '1 horário disponível'
                : `${dia.quantidadeHorarios} horários disponíveis`,
    }));
    const primeiroDiaDaProximaPagina = disponibilidade.dias[diasVisiveis.length];
    if (temMais && primeiroDiaDaProximaPagina) {
        rows.push({
            id: encodeInteractiveAction({
                type: 'days-more',
                serviceId: servico.id,
                date: primeiroDiaDaProximaPagina.data.replaceAll('-', ''),
            }),
            title: INTERACTIVE_MORE_DAYS_TITLE,
            description: '',
        });
    }
    if (linhasDaFila > 0) {
        rows.push({
            id: encodeInteractiveAction({
                type: 'waitlist-days',
                serviceId: servico.id,
            }),
            title: WAITLIST_ROW_TITLE,
            description: WAITLIST_ROW_DESCRIPTION,
        });
    }
    rows.push({
        id: encodeInteractiveAction({
            type: 'other-date',
            serviceId: servico.id,
        }),
        title: INTERACTIVE_OTHER_DAY_TITLE,
        description: INTERACTIVE_OTHER_DAY_DESCRIPTION,
    });

    await sendWhatsAppInteractive(phone, {
        type: 'list',
        body: `${aviso ? `${aviso}\n\n` : ''}Escolha o dia para ${servico.nome}:`,
        buttonLabel: INTERACTIVE_DAY_LIST_BUTTON,
        sectionTitle: INTERACTIVE_DAY_LIST_SECTION,
        rows,
    });
    getInteractiveFlowStateStore().set(phone, {
        serviceId: servico.id,
        etapa: 'dia',
    });
}

function classificarHorariosPorPeriodo(
    horarios: string[],
): Record<InteractivePeriod, string[]> {
    const periodos: Record<InteractivePeriod, string[]> = {
        m: [],
        t: [],
        n: [],
    };
    for (const horario of horarios) {
        const [hora, minuto] = horario.split(':').map(Number);
        const minutosDoDia = hora * 60 + minuto;
        const periodo: InteractivePeriod =
            minutosDoDia < 12 * 60 ? 'm' : minutosDoDia < 18 * 60 ? 't' : 'n';
        periodos[periodo].push(horario);
    }
    return periodos;
}

function filtrarHorariosPorPeriodo(
    horarios: string[],
    periodo: InteractivePagePeriod,
): string[] {
    return periodo === 'a'
        ? horarios
        : classificarHorariosPorPeriodo(horarios)[periodo];
}

function paginarHorarios(
    horarios: string[],
    offset: number,
): { horarios: string[]; proximoOffset: number | null } {
    if (offset === 0 && horarios.length <= INTERACTIVE_DIRECT_LIST_MAX_SLOTS) {
        return { horarios, proximoOffset: null };
    }
    const pagina = horarios.slice(offset, offset + INTERACTIVE_SLOT_PAGE_SIZE);
    const proximoOffset =
        offset + pagina.length < horarios.length
            ? offset + INTERACTIVE_SLOT_PAGE_SIZE
            : null;
    return { horarios: pagina, proximoOffset };
}

function formatarHorarioFim(horario: string, duracaoMinutos: number): string {
    const [hora, minuto] = horario.split(':').map(Number);
    const fim = hora * 60 + minuto + duracaoMinutos;
    return `${String(Math.floor(fim / 60)).padStart(2, '0')}:${String(fim % 60).padStart(2, '0')}`;
}

async function atualizarListaDias(
    phone: string,
    servicoId: string,
): Promise<void> {
    try {
        const disponibilidade = await buscarPaginaDias(phone, servicoId);
        if (!disponibilidade.servico) {
            await enviarListaServicos(phone, SERVICE_NOT_AVAILABLE_TEXT);
            return;
        }
        await enviarListaDias(phone, disponibilidade.servico, disponibilidade);
    } catch {
        await sendWhatsAppText(phone, INTERACTIVE_SLOT_LOAD_FAILED_TEXT);
    }
}

async function enviarListaHorarios(
    phone: string,
    disponibilidade: HorariosDiaInterativo,
    horarios: string[],
    periodo: InteractivePagePeriod,
    offset = 0,
): Promise<void> {
    const servico = disponibilidade.servico;
    if (!servico) {
        await enviarListaServicos(phone, SERVICE_NOT_AVAILABLE_TEXT);
        return;
    }

    const pagina = paginarHorarios(horarios, offset);
    const rows = pagina.horarios.map((horario) => ({
        id: encodeInteractiveAction({
            type: 'slot',
            serviceId: servico.id,
            dateTime: `${disponibilidade.data.replaceAll('-', '')}${horario.replace(':', '')}`,
        }),
        title: horario,
        description: `até ${formatarHorarioFim(horario, servico.duracaoMinutos)}`,
    }));
    if (pagina.proximoOffset !== null) {
        rows.push({
            id: encodeInteractiveAction({
                type: 'more',
                serviceId: servico.id,
                date: disponibilidade.data.replaceAll('-', ''),
                period: periodo,
                offset: pagina.proximoOffset,
            }),
            title: INTERACTIVE_MORE_SLOTS_TITLE,
            description: '',
        });
    }
    rows.push({
        id: encodeInteractiveAction({
            type: 'service',
            serviceId: servico.id,
        }),
        title: INTERACTIVE_OTHER_DAY_TITLE,
        description: INTERACTIVE_OTHER_DAY_DESCRIPTION,
    });

    await sendWhatsAppInteractive(phone, {
        type: 'list',
        body: `${INTERACTIVE_SLOT_LIST_PROMPT} ${servico.nome} em ${formatarDataDaLista(disponibilidade.data)}:`,
        buttonLabel: INTERACTIVE_SLOT_LIST_BUTTON,
        sectionTitle: INTERACTIVE_SLOT_LIST_SECTION,
        rows,
    });
    getInteractiveFlowStateStore().set(phone, {
        serviceId: servico.id,
        data: disponibilidade.data,
        periodo,
        etapa: 'horario',
    });
}

/** Falha ao oferecer a fila não impede a resposta normal de dia sem vaga. */
async function tentarOferecerFila(
    phone: string,
    servicoId: string,
    data: string,
): Promise<boolean> {
    try {
        return await oferecerFila(phone, servicoId, data);
    } catch (error) {
        console.warn('[WEBHOOK] Falha ao oferecer fila de espera.', {
            erro: describeSafeError(error),
        });
        return false;
    }
}

async function mostrarHorariosDia(
    phone: string,
    disponibilidade: HorariosDiaInterativo,
    periodoSolicitado?: InteractivePagePeriod,
    offset = 0,
    avisarDiaEsgotado = true,
): Promise<void> {
    if (disponibilidade.status === 'snapshot_indisponivel') {
        await sendWhatsAppText(phone, INTERACTIVE_SLOT_LOAD_FAILED_TEXT);
        return;
    }
    if (!disponibilidade.servico) {
        await enviarListaServicos(phone, SERVICE_NOT_AVAILABLE_TEXT);
        return;
    }
    if (disponibilidade.horarios.length === 0) {
        if (
            await tentarOferecerFila(
                phone,
                disponibilidade.servico.id,
                disponibilidade.data,
            )
        ) {
            return;
        }
        if (avisarDiaEsgotado) {
            await sendWhatsAppText(phone, INTERACTIVE_STALE_DAY_TEXT);
        }
        await atualizarListaDias(phone, disponibilidade.servico.id);
        return;
    }

    const periodos = classificarHorariosPorPeriodo(disponibilidade.horarios);
    if (periodoSolicitado !== undefined) {
        const selecionados = filtrarHorariosPorPeriodo(
            disponibilidade.horarios,
            periodoSolicitado,
        );
        if (selecionados.length === 0) {
            await mostrarHorariosDia(phone, disponibilidade);
            return;
        }
        if (
            offset < 0 ||
            offset >= selecionados.length ||
            offset % INTERACTIVE_SLOT_PAGE_SIZE !== 0
        ) {
            await sendWhatsAppText(phone, INTERACTIVE_UNAVAILABLE_TEXT);
            return;
        }
        await enviarListaHorarios(
            phone,
            disponibilidade,
            selecionados,
            periodoSolicitado,
            offset,
        );
        return;
    }

    if (disponibilidade.horarios.length <= INTERACTIVE_DIRECT_LIST_MAX_SLOTS) {
        await enviarListaHorarios(
            phone,
            disponibilidade,
            disponibilidade.horarios,
            'a',
        );
        return;
    }

    const periodosDisponiveis = (
        Object.keys(INTERACTIVE_PERIOD_TITLES) as InteractivePeriod[]
    ).filter((periodo) => periodos[periodo].length > 0);
    if (periodosDisponiveis.length === 1) {
        const periodo = periodosDisponiveis[0]!;
        await enviarListaHorarios(
            phone,
            disponibilidade,
            periodos[periodo],
            periodo,
        );
        return;
    }

    await sendWhatsAppInteractive(phone, {
        type: 'buttons',
        body: `${INTERACTIVE_PERIOD_LIST_PROMPT} ${disponibilidade.servico.nome} em ${formatarDataDaLista(disponibilidade.data)}:`,
        buttons: periodosDisponiveis.map((periodo) => ({
            id: encodeInteractiveAction({
                type: 'period',
                serviceId: disponibilidade.servico!.id,
                date: disponibilidade.data.replaceAll('-', ''),
                period: periodo,
            }),
            title: INTERACTIVE_PERIOD_TITLES[periodo],
        })),
    });
    getInteractiveFlowStateStore().set(phone, {
        serviceId: disponibilidade.servico.id,
        data: disponibilidade.data,
        etapa: 'periodo',
    });
}

async function talvezEnviarMenuInicial(
    phone: string,
    text: string,
): Promise<boolean> {
    if (
        !detectarSaudacaoPura(text, carregarIdentidadeBarbeiro()) ||
        !interactiveAtivoPara(phone).ativo
    ) {
        return false;
    }

    const agora = Date.now();
    if (menuEnviadoRecentemente(phone, agora)) {
        return false;
    }
    if (
        await getPendingAgendamentoRepository().obterValido(phone, new Date())
    ) {
        return false;
    }

    // Voltar ao menu abandona uma troca em andamento, para não afetar o próximo pedido.
    const estado = getInteractiveFlowStateStore().get(phone);
    if (estado && agendamentoDaTroca(estado.serviceId)) {
        getInteractiveFlowStateStore().clear(phone);
    }
    await sendWhatsAppInteractive(phone, menuInicial());
    INTERACTIVE_MENU_SENT_AT.set(phone, Date.now());
    return true;
}

let audioLimiter: AudioLimiter | null = null;
let audioLimiterConfig = '';

function getAudioLimiter(): AudioLimiter {
    const config = getAudioConfig();
    const key = `${config.maxConcurrency}:${config.maxQueue}`;
    if (!audioLimiter || audioLimiterConfig !== key) {
        audioLimiter = new AudioLimiter(config.maxConcurrency, config.maxQueue);
        audioLimiterConfig = key;
    }
    return audioLimiter;
}

function logAudioResult(data: {
    phone: string;
    resultado: 'success' | AudioFailureReason;
    bytesBaixados: number | null;
    mime: string | null;
    sha256Match: boolean | null;
    downloadMs: number;
    transcribeMs: number;
    transcriptChars: number;
    estado: EstadoEscalonamento;
}): void {
    console.info('[WEBHOOK] audio_transcricao', {
        telefone: mascararTelefone(data.phone),
        resultado: data.resultado,
        bytesBaixados: data.bytesBaixados,
        mime: data.mime,
        sha256Match: data.sha256Match,
        downloadMs: data.downloadMs,
        transcribeMs: data.transcribeMs,
        transcriptChars: data.transcriptChars,
        estado: data.estado,
    });
}

class AudioProcessingError extends Error {
    constructor(readonly reason: AudioFailureReason) {
        super(reason);
        this.name = 'AudioProcessingError';
    }
}

async function enviarAvisoDeMidia(
    phone: string,
    estadoAtual: EstadoEscalonamento,
    texto: string,
    audio: boolean,
    provider: string,
    rawType: string,
): Promise<void> {
    const claim = await getEscalationStateRepository().reivindicarAvisoMidia(
        phone,
        new Date(),
        getMediaNoticeCooldownMs(),
    );
    if (!claim.reivindicado) {
        if (audio) {
            console.info('[WEBHOOK] Falha de áudio suprimida', {
                provider,
                kind: 'non_text',
                rawType,
                estado: estadoAtual,
                aviso: 'cooldown',
                telefone: mascararTelefone(phone),
            });
        } else {
            console.info('[WEBHOOK] Mídia não textual suprimida', {
                provider,
                kind: 'non_text',
                rawType,
                estado: estadoAtual,
                aviso: 'cooldown',
                telefone: mascararTelefone(phone),
            });
        }
        return;
    }

    try {
        await sendWhatsAppText(phone, texto);
        console.info(
            audio
                ? '[WEBHOOK] Aviso de falha de áudio enviado'
                : '[WEBHOOK] Aviso de mídia não textual enviado',
            {
                provider,
                kind: 'non_text',
                rawType,
                estado: estadoAtual,
                aviso: 'enviado',
                telefone: mascararTelefone(phone),
            },
        );
    } catch (error) {
        try {
            await getEscalationStateRepository().liberarAvisoMidia(
                phone,
                claim.reivindicadoEm,
            );
        } catch {
            console.error(
                audio
                    ? '[WEBHOOK] Falha ao liberar cooldown do aviso de áudio.'
                    : '[WEBHOOK] Falha ao liberar cooldown do aviso de mídia não textual.',
            );
        }
        console.error(
            audio
                ? '[WEBHOOK] Falha ao enviar aviso de falha de áudio.'
                : '[WEBHOOK] Falha ao enviar aviso de mídia não textual.',
            { erro: describeSafeError(error) },
        );
    }
}

type ResultadoComprovante =
    | 'avaliacao_enviada'
    | 'avaliacao_falha_envio'
    | 'resposta_neutra_enviada'
    | 'resposta_neutra_falha'
    | 'silencioso'
    | 'estado_nao_bot'
    | 'aviso_padrao';

async function estadoAindaBot(phone: string): Promise<boolean> {
    const estado = await obterEstadoEscalonamento(phone);
    return !estado || estado.estado === EstadoEscalonamento.BOT;
}

// O cooldown de mídia só é reivindicado ao enviar o aviso padrão; o custo do Gemini é limitado pelo orçamento por telefone.
async function tentarFluxoComprovante(
    phone: string,
    message: IncomingWhatsAppMessage,
    estadoAtual: EstadoEscalonamento,
    reviewUrl: string,
    usageContext: GeminiUsageContext,
): Promise<void> {
    const rawType = message.rawType ?? 'non_text';
    const config = getComprovanteConfig();
    const media = message.media;

    let resultado: ResultadoComprovante = 'aviso_padrao';
    let motivo = 'nao_comprovante';
    try {
        const mimePayload = normalizeAudioMimeType(media?.mimeType);
        if (mimePayload && !MIME_TYPES_COMPROVANTE.has(mimePayload)) {
            motivo = 'mime_nao_suportado';
        } else if (
            !(await getEscalationStateRepository().consumirOrcamentoClassificacaoMidia(
                phone,
                {
                    agora: new Date(),
                    windowMs: config.janelaMs,
                    maxClassificacoes: config.maxClassificacoes,
                },
            ))
        ) {
            motivo = 'orcamento_esgotado';
        } else {
            const release = await getAudioLimiter().acquire();
            try {
                const downloaded = await downloadYCloudMedia(
                    media?.link ?? '',
                    config.maxBytes,
                    config.downloadTimeoutMs,
                );
                if (!downloaded.ok) {
                    motivo = `download_${downloaded.reason}`;
                } else {
                    const mime =
                        mimePayload ??
                        normalizeAudioMimeType(downloaded.contentType);
                    if (!mime || !MIME_TYPES_COMPROVANTE.has(mime)) {
                        motivo = 'mime_nao_suportado';
                    } else {
                        const classificacao = await classificarMidiaComprovante(
                            downloaded.data,
                            mime,
                            usageContext,
                        );
                        if (!classificacao.ok) {
                            motivo = 'classificacao_invalida';
                        } else if (!ehComprovanteConfiavel(classificacao)) {
                            motivo = `tipo_${classificacao.tipo}`;
                        } else {
                            ({ resultado, motivo } =
                                await responderComprovanteConfiavel(
                                    phone,
                                    reviewUrl,
                                ));
                        }
                    }
                }
            } finally {
                release();
            }
        }
    } catch (error) {
        motivo = 'erro';
        console.error('[WEBHOOK] Falha no fluxo de comprovante.', {
            erro: describeSafeError(error),
        });
    }

    console.info('[WEBHOOK] comprovante_midia', {
        provider: message.provider,
        rawType,
        resultado,
        motivo,
        telefone: mascararTelefone(phone),
    });

    if (resultado === 'aviso_padrao') {
        if (!(await estadoAindaBot(phone))) {
            return;
        }
        await enviarAvisoDeMidia(
            phone,
            estadoAtual,
            MEDIA_NOTICE,
            false,
            message.provider,
            rawType,
        );
    }
}

async function responderComprovanteConfiavel(
    phone: string,
    reviewUrl: string,
): Promise<{ resultado: ResultadoComprovante; motivo: string }> {
    const cliente = await buscarClientePorTelefoneVariantes(phone);
    if (!cliente) {
        return {
            resultado: 'aviso_padrao',
            motivo: 'cliente_nao_encontrado',
        };
    }

    // Relido antes de reservar para não queimar a reserva do dia se um humano assumiu.
    if (!(await estadoAindaBot(phone))) {
        console.info('[WEBHOOK] comprovante_estado_mudou', {
            telefone: mascararTelefone(phone),
        });
        return { resultado: 'estado_nao_bot', motivo: 'estado_mudou' };
    }

    const reserva = await reservarAvaliacaoDoDia(cliente.id, new Date());
    const motivo = `reserva_${reserva.resultado}`;

    if (reserva.resultado === 'RESERVADO') {
        // Sem reverter a reserva em falha de envio: no máximo um pedido por cliente/dia.
        try {
            await sendWhatsAppText(
                phone,
                montarMensagemAvaliacaoGoogle(reviewUrl),
            );
            return { resultado: 'avaliacao_enviada', motivo };
        } catch (error) {
            console.error('[WEBHOOK] Falha ao enviar pedido de avaliação.', {
                erro: describeSafeError(error),
            });
            return { resultado: 'avaliacao_falha_envio', motivo };
        }
    }

    if (reserva.resultado === 'SEM_ELEGIVEL') {
        return { resultado: await enviarRespostaNeutra(phone), motivo };
    }

    return { resultado: 'silencioso', motivo };
}

async function enviarRespostaNeutra(
    phone: string,
): Promise<ResultadoComprovante> {
    if (!(await estadoAindaBot(phone))) {
        console.info('[WEBHOOK] comprovante_estado_mudou', {
            telefone: mascararTelefone(phone),
        });
        return 'estado_nao_bot';
    }

    try {
        await sendWhatsAppText(phone, MENSAGEM_COMPROVANTE_NEUTRA);
        console.info('[WEBHOOK] comprovante_resposta_neutra', {
            resultado: 'enviada',
            telefone: mascararTelefone(phone),
        });
        return 'resposta_neutra_enviada';
    } catch (error) {
        console.error('[WEBHOOK] comprovante_resposta_neutra', {
            resultado: 'falha',
            erro: describeSafeError(error),
        });
        return 'resposta_neutra_falha';
    }
}

async function processarAudio(
    phone: string,
    message: IncomingWhatsAppMessage,
    estadoAtual: EstadoEscalonamento,
    usageContext: GeminiUsageContext,
): Promise<void> {
    const config = getAudioConfig();
    const media = message.media;
    const startedAt = Date.now();
    let bytesBaixados: number | null = null;
    let mime: string | null = null;
    let sha256Match: boolean | null = null;
    let downloadMs = 0;
    let transcribeMs = 0;
    let transcriptChars = 0;
    let result: 'success' | AudioFailureReason = 'error';

    try {
        const release = await getAudioLimiter().acquire();
        try {
            const estadoAntesDownload = await obterEstadoEscalonamento(phone);
            if (
                estadoAntesDownload &&
                estadoAntesDownload.estado !== EstadoEscalonamento.BOT
            ) {
                return;
            }

            const downloaded = await downloadYCloudMedia(
                media?.link ?? '',
                config.maxBytes,
                config.downloadTimeoutMs,
            );
            downloadMs = Date.now() - startedAt;
            if (!downloaded.ok) {
                throw new AudioProcessingError(downloaded.reason);
            }

            bytesBaixados = downloaded.data.length;
            const payloadMime = normalizeAudioMimeType(media?.mimeType);
            mime =
                payloadMime ?? normalizeAudioMimeType(downloaded.contentType);
            if (!mime || !AUDIO_TRANSCRIPTION_MIME_TYPES.has(mime)) {
                throw new AudioProcessingError('unsupported_format');
            }
            sha256Match = compareAudioSha256(
                downloaded.data,
                media?.sha256 ?? null,
            );

            const transcribeStartedAt = Date.now();
            const transcription = await transcreverAudio(
                downloaded.data,
                mime,
                usageContext,
            );
            transcribeMs = Date.now() - transcribeStartedAt;
            if (!transcription.ok) {
                throw new AudioProcessingError(
                    transcription.reason === 'empty'
                        ? 'transcription_empty'
                        : transcription.reason === 'unintelligible'
                          ? 'transcription_unintelligible'
                          : transcription.reason,
                );
            }
            transcriptChars = transcription.text.length;
            if (transcription.text.length > MAX_MESSAGE_LENGTH) {
                throw new AudioProcessingError(AUDIO_MAX_FAILURE_REASON);
            }

            await processarTextoDeCliente(
                phone,
                transcription.text,
                message.messageId,
                usageContext,
            );
            result = 'success';
        } finally {
            release();
        }
    } catch (error) {
        result =
            error instanceof AudioProcessingError
                ? error.reason
                : error instanceof AudioQueueFullError
                  ? 'queue_full'
                  : 'error';
        if (!(error instanceof AudioProcessingError)) {
            console.error('[WEBHOOK] Falha no processamento de áudio.', {
                erro: describeSafeError(error),
            });
        }
    }

    logAudioResult({
        phone,
        resultado: result,
        bytesBaixados,
        mime,
        sha256Match,
        downloadMs,
        transcribeMs,
        transcriptChars,
        estado: estadoAtual,
    });

    if (result !== 'success') {
        const estadoAntesAviso = await obterEstadoEscalonamento(phone);
        if (
            estadoAntesAviso &&
            estadoAntesAviso.estado !== EstadoEscalonamento.BOT
        ) {
            return;
        }

        await enviarAvisoDeMidia(
            phone,
            estadoAtual,
            AUDIO_FAILURE_NOTICE,
            true,
            message.provider,
            message.rawType ?? 'audio',
        );
    }
}

async function processarTextoDeCliente(
    phone: string,
    text: string,
    messageId: string | null,
    usageContext: GeminiUsageContext,
    prefiltersPassed = false,
    servicoIdHandoff?: string,
): Promise<void> {
    if (!prefiltersPassed) {
        const estado = await obterEstadoEscalonamento(phone);

        if (
            estado?.estado === EstadoEscalonamento.ESCALADO ||
            estado?.estado === EstadoEscalonamento.HUMANO_ATIVO
        ) {
            console.debug(
                `[WEBHOOK] Mensagem ignorada durante escalonamento | numero: ${mascararTelefone(phone)}`,
            );
            return;
        }

        if (detectarPedidoHumano(text, carregarIdentidadeBarbeiro())) {
            console.info('[WEBHOOK] Pedido de atendimento humano escalonado', {
                origem: 'prefiltro',
            });
            await escalarParaHumano(phone, 'palavra_chave');
            return;
        }
    }

    const blockDecision = evaluateIncomingMessage(text);

    if (blockDecision.blocked && blockDecision.response) {
        console.log(
            `[WEBHOOK] Mensagem bloqueada: ${blockDecision.reason} | numero: ${mascararTelefone(phone)}`,
        );
        await sendWhatsAppText(phone, blockDecision.response);
        return;
    }

    if (servicoIdHandoff) {
        await processarMensagemWhatsapp(
            phone,
            text,
            messageId,
            usageContext,
            servicoIdHandoff,
        );
        return;
    }
    const resultado = await processarMensagemWhatsapp(
        phone,
        text,
        messageId,
        usageContext,
    );
    if (resultado?.menuServicos) {
        await enviarListaServicosParaConsulta(
            phone,
            resultado.menuServicos.data,
            resultado.menuServicos.dataIndefinida,
        );
    }
    if (resultado?.filaEspera) {
        await seguirPedidoDeFila(phone, resultado.filaEspera);
    }
}

/** Pedido de fila feito em texto livre e interpretado pelo Gemini. */
async function seguirPedidoDeFila(
    phone: string,
    { servicoId, data }: { servicoId: string; data: string },
): Promise<void> {
    try {
        if ((await entrarNaFila(phone, servicoId, data)) === 'nao_lotado') {
            await mostrarHorariosDia(
                phone,
                await calcularHorariosDiaInterativo(servicoId, data),
            );
        }
    } catch (error) {
        console.error('[WEBHOOK] Falha ao seguir pedido de fila de espera.', {
            erro: describeSafeError(error),
        });
        await sendWhatsAppText(phone, WAITLIST_FAILED_TEXT);
    }
}

function normalizarTextoAtalho(text: string): string {
    return normalizarSemAcentos(text)
        .toLocaleLowerCase('pt-BR')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim();
}

/**
 * Etapa `data_digitada`: interpreta a data sem Gemini. Devolve false quando o
 * texto não é uma data, para o chamador seguir ao Gemini com o estado injetado.
 */
async function processarDataDigitada(
    phone: string,
    text: string,
    serviceId: string,
): Promise<boolean> {
    const hoje = chaveDataEmBrasilia(new Date());
    const interpretada = interpretarDataDigitada(text, hoje);
    if (!interpretada) {
        return false;
    }
    if (!(await trocaPermitida(phone, serviceId))) {
        return true;
    }

    // Renova o TTL do estado: o cliente continua na etapa de data.
    const manterEtapa = () =>
        getInteractiveFlowStateStore().set(phone, {
            serviceId,
            etapa: 'data_digitada',
        });

    if (interpretada.tipo === 'invalida' || interpretada.tipo === 'passado') {
        manterEtapa();
        await sendWhatsAppText(
            phone,
            interpretada.tipo === 'invalida'
                ? INTERACTIVE_INVALID_DATE_TEXT
                : INTERACTIVE_PAST_DATE_TEXT,
        );
        return true;
    }

    const { data } = interpretada;
    try {
        const horarios = await calcularHorariosDiaInterativo(serviceId, data);
        if (horarios.status === 'snapshot_indisponivel') {
            manterEtapa();
            await sendWhatsAppText(phone, INTERACTIVE_SLOT_LOAD_FAILED_TEXT);
            return true;
        }
        if (!horarios.servico) {
            await enviarListaServicos(phone, SERVICE_NOT_AVAILABLE_TEXT);
            return true;
        }
        if (horarios.horarios.length > 0) {
            await mostrarHorariosDia(phone, horarios);
            return true;
        }

        if (await tentarOferecerFila(phone, serviceId, data)) {
            return true;
        }

        const proximos = await calcularDiasDisponiveisInterativos(
            serviceId,
            undefined,
            { aPartirDe: data, limite: INTERACTIVE_NEAREST_DAYS_LIMIT },
        );
        if (!proximos.servico) {
            await enviarListaServicos(phone, SERVICE_NOT_AVAILABLE_TEXT);
            return true;
        }
        const dataFormatada = formatarDataDaLista(data);
        if (proximos.horizonteAte && data > proximos.horizonteAte) {
            await sendWhatsAppText(
                phone,
                `Só consigo agendar até ${formatarDataDaLista(proximos.horizonteAte)}. ${dataFormatada} está fora desse período.`,
            );
            await atualizarListaDias(phone, serviceId);
            return true;
        }
        if (proximos.dias.length === 0) {
            await sendWhatsAppText(
                phone,
                `Não há horários livres em ${dataFormatada} nem nos dias seguintes.`,
            );
            await atualizarListaDias(phone, serviceId);
            return true;
        }
        await enviarListaDias(
            phone,
            proximos.servico,
            proximos,
            `Não há horários livres em ${dataFormatada}. Estes são os dias com vaga mais próximos.`,
        );
    } catch {
        manterEtapa();
        await sendWhatsAppText(phone, INTERACTIVE_SLOT_LOAD_FAILED_TEXT);
    }
    return true;
}

// Deliberado: o rate limit já contou este texto como texto livre (janela e teto diário); o atalho não altera isso.
async function tentarAtalhoTextoFluxoInterativo(
    phone: string,
    message: IncomingWhatsAppMessage,
    text: string,
    usageContext: GeminiUsageContext,
): Promise<boolean> {
    const estado = getInteractiveFlowStateStore().get(phone);
    if (
        estado?.etapa !== 'confirmacao_troca' &&
        (await tentarAceitePorTexto(phone, text))
    ) {
        return true;
    }
    if (!estado || !interactiveAtivoPara(phone).ativo) {
        return false;
    }

    const normalizado = normalizarTextoAtalho(text);
    if (normalizado === 'outro dia') {
        // Com a lista de dias na tela, "outro dia" pede a data digitada; nas demais
        // etapas volta à lista de dias, para nunca repetir a mesma mensagem.
        await processarAcaoInterativa(
            phone,
            message,
            estado.etapa === 'dia'
                ? { type: 'other-date', serviceId: estado.serviceId }
                : { type: 'service', serviceId: estado.serviceId },
            usageContext,
        );
        return true;
    }

    if (estado.etapa === 'nome_fila') {
        return processarNomeDaFila(phone, text);
    }

    if (estado.etapa === 'data_digitada') {
        return processarDataDigitada(phone, text, estado.serviceId);
    }

    let periodo: InteractivePeriod;
    switch (normalizado) {
        case 'manha':
            periodo = 'm';
            break;
        case 'tarde':
            periodo = 't';
            break;
        case 'noite':
            periodo = 'n';
            break;
        default:
            return false;
    }
    if (estado.etapa !== 'periodo' || !estado.data) {
        return false;
    }
    if (!(await trocaPermitida(phone, estado.serviceId))) {
        return true;
    }

    let disponibilidade: HorariosDiaInterativo;
    try {
        disponibilidade = await calcularHorariosDiaInterativo(
            estado.serviceId,
            estado.data,
        );
    } catch {
        return false;
    }
    if (
        disponibilidade.status === 'snapshot_indisponivel' ||
        !disponibilidade.servico ||
        filtrarHorariosPorPeriodo(disponibilidade.horarios, periodo).length ===
            0
    ) {
        return false;
    }

    await mostrarHorariosDia(phone, disponibilidade, periodo);
    return true;
}

async function processarMensagemRecebidaInterno(
    message: IncomingWhatsAppMessage,
    suppliedInteractiveDecision?: WhatsAppInteractiveDecision,
): Promise<void> {
    const { phone, text } = message;
    const isInteractiveReply = message.kind === 'interactive_reply';
    const interactiveAction = isInteractiveReply
        ? decodeInteractiveAction(message.interactiveReply?.replyId)
        : null;
    const interactiveDecision = isInteractiveReply
        ? (suppliedInteractiveDecision ?? interactiveAtivoPara(phone ?? ''))
        : null;

    if (isInteractiveReply && !interactiveDecision?.ativo) {
        return;
    }

    if (
        !phone ||
        message.kind === 'unknown' ||
        (message.kind === 'text' && !text)
    ) {
        return;
    }

    try {
        const usageContext: GeminiUsageContext = {
            origem:
                message.kind === 'non_text' && message.rawType === 'audio'
                    ? 'audio'
                    : message.kind === 'non_text' &&
                        (message.rawType === 'image' ||
                            message.rawType === 'document')
                      ? 'comprovante'
                      : 'texto',
            correlationId: randomUUID(),
        };

        if (message.kind === 'non_text') {
            const estado = await obterEstadoEscalonamento(phone);
            const estadoAtual = estado?.estado ?? EstadoEscalonamento.BOT;
            if (estadoAtual !== EstadoEscalonamento.BOT) {
                console.info('[WEBHOOK] Mídia não textual suprimida', {
                    provider: message.provider,
                    kind: message.kind,
                    rawType: message.rawType,
                    estado: estadoAtual,
                    aviso: 'estado',
                    telefone: mascararTelefone(phone),
                });
                return;
            }

            const audioConfig = getAudioConfig();
            if (
                message.rawType === 'audio' &&
                audioConfig.transcriptionEnabled &&
                message.media?.link
            ) {
                await processarAudio(phone, message, estadoAtual, usageContext);
                return;
            }

            const avaliacaoConfig = getAvaliacaoGoogleConfig();
            if (
                avaliacaoConfig.enabled &&
                avaliacaoConfig.reviewUrl &&
                message.provider === 'ycloud' &&
                (message.rawType === 'image' ||
                    message.rawType === 'document') &&
                message.media?.link
            ) {
                await tentarFluxoComprovante(
                    phone,
                    message,
                    estadoAtual,
                    avaliacaoConfig.reviewUrl,
                    usageContext,
                );
                return;
            }

            await enviarAvisoDeMidia(
                phone,
                estadoAtual,
                MEDIA_NOTICE,
                false,
                message.provider,
                message.rawType ?? 'non_text',
            );
            return;
        }

        const estado = await obterEstadoEscalonamento(phone);
        // Quem respondeu à pergunta de cancelamento não pode ficar sem retorno
        // achando que desmarcou: essa resposta vale mesmo com humano na conversa.
        const respondeCancelamento =
            interactiveAction?.type === 'cancel-confirm' ||
            interactiveAction?.type === 'cancel-keep';
        if (
            !respondeCancelamento &&
            (estado?.estado === EstadoEscalonamento.ESCALADO ||
                estado?.estado === EstadoEscalonamento.HUMANO_ATIVO)
        ) {
            console.debug(
                `[WEBHOOK] Mensagem ignorada durante escalonamento | numero: ${mascararTelefone(phone)}`,
            );
            return;
        }

        if (
            !isInteractiveReply &&
            text &&
            detectarPedidoHumano(text, carregarIdentidadeBarbeiro())
        ) {
            console.info('[WEBHOOK] Pedido de atendimento humano escalonado', {
                origem: 'prefiltro',
            });
            await escalarParaHumano(phone, 'palavra_chave');
            return;
        }

        const rateLimitConfig = parseWhatsAppRateLimitConfig();
        const now = new Date();
        const configuredBarberPhone = process.env.BARBER_PHONE?.trim();
        const isBarberPhone = Boolean(
            configuredBarberPhone &&
            normalizarTelefone(phone) ===
                normalizarTelefone(configuredBarberPhone),
        );
        const isQuickReply = message.rawType === 'button';
        let rateLimitDecision: IncomingMessageRateLimitDecision = {
            resultado: 'PERMITIDO' as const,
            janelaContador: null as number | null,
            contadorDiario: null as number | null,
            diaLocal: null as string | null,
            bloqueadoAte: null as Date | null,
        };

        if (!isBarberPhone && !isQuickReply) {
            rateLimitDecision =
                await getEscalationStateRepository().contabilizarMensagemBot(
                    phone,
                    {
                        agora: now,
                        diaLocal: formatInTimeZone(
                            now,
                            TIME_ZONE,
                            'yyyy-MM-dd',
                        ),
                        windowMs: rateLimitConfig.windowMs,
                        maxMessages: rateLimitConfig.maxMessages,
                        softblockMs: rateLimitConfig.softblockMs,
                        dailyMaxMessages: rateLimitConfig.dailyMaxMessages,
                        contabilizarNaJanela: !(
                            isInteractiveReply && interactiveAction !== null
                        ),
                    },
                );
        }

        if (rateLimitDecision.resultado === 'TETO_DIARIO') {
            console.info('[WEBHOOK] teto_diario_excedido', {
                evento: 'teto_diario_excedido',
                diaLocal: rateLimitDecision.diaLocal,
                contador: rateLimitDecision.contadorDiario,
                telefone: mascararTelefone(phone),
            });
            return;
        }

        if (
            rateLimitDecision.resultado === 'BLOQUEADO_SILENCIO' ||
            rateLimitDecision.resultado === 'BLOQUEADO_PRIMEIRO_AVISO'
        ) {
            console.info('[WEBHOOK] rate_limit_excedido', {
                evento: 'rate_limit_excedido',
                contador: rateLimitDecision.janelaContador,
                limite: rateLimitConfig.maxMessages,
                janelaMs: rateLimitConfig.windowMs,
                telefone: mascararTelefone(phone),
            });

            if (rateLimitDecision.resultado === 'BLOQUEADO_PRIMEIRO_AVISO') {
                const claimedAt = now;
                try {
                    await sendWhatsAppText(phone, rateLimitConfig.noticeText);
                    console.info('[WEBHOOK] softblock_aviso_enviado', {
                        evento: 'softblock_aviso_enviado',
                        telefone: mascararTelefone(phone),
                    });
                } catch (error) {
                    try {
                        await getEscalationStateRepository().liberarAvisoLimite(
                            phone,
                            claimedAt,
                        );
                    } catch {
                        console.error(
                            '[WEBHOOK] Falha ao liberar claim do aviso de limite.',
                        );
                    }
                    console.error(
                        '[WEBHOOK] Falha ao enviar aviso de limite.',
                        { erro: describeSafeError(error) },
                    );
                }
            }
            return;
        }

        if (
            !isInteractiveReply &&
            message.kind === 'text' &&
            text &&
            (await talvezEnviarMenuInicial(phone, text))
        ) {
            return;
        }

        if (rateLimitDecision.resultado === 'NAO_APLICAVEL') {
            if (isInteractiveReply) {
                await processarRespostaInterativa(phone, message, usageContext);
                return;
            }
            if (!text) {
                return;
            }
            if (
                await tentarAtalhoTextoFluxoInterativo(
                    phone,
                    message,
                    text,
                    usageContext,
                )
            ) {
                return;
            }
            await processarTextoDeCliente(
                phone,
                text,
                message.messageId,
                usageContext,
            );
            return;
        }

        if (isInteractiveReply) {
            await processarRespostaInterativa(phone, message, usageContext);
            return;
        }

        if (!text) {
            return;
        }

        if (
            !temConteudo(text) &&
            !ehConfirmacaoInequivoca(text) &&
            !(await getPendingAgendamentoRepository().obterValido(
                phone,
                new Date(),
            ))
        ) {
            console.info('[WEBHOOK] mensagem_sem_conteudo_ignorada', {
                evento: 'mensagem_sem_conteudo_ignorada',
                motivo: 'sem_letras_ou_numeros',
                telefone: mascararTelefone(phone),
            });
            return;
        }

        if (
            await tentarAtalhoTextoFluxoInterativo(
                phone,
                message,
                text,
                usageContext,
            )
        ) {
            return;
        }

        await processarTextoDeCliente(
            phone,
            text,
            message.messageId,
            usageContext,
            true,
        );
    } catch {
        console.error('[WEBHOOK] Falha no processamento assíncrono.');
    }
}

export function processarMensagemRecebida(
    message: IncomingWhatsAppMessage,
    interactiveDecision?: WhatsAppInteractiveDecision,
): Promise<void> {
    if (!message.phone) {
        return processarMensagemRecebidaInterno(message, interactiveDecision);
    }

    return runExclusive(message.phone, async () => {
        try {
            await processarMensagemRecebidaInterno(
                message,
                interactiveDecision,
            );
        } catch {
            console.error('[WEBHOOK] Falha no processamento assíncrono.');
        }
    });
}

export const __testables = {
    classificarHorariosPorPeriodo,
    filtrarHorariosPorPeriodo,
    paginarHorarios,
};
