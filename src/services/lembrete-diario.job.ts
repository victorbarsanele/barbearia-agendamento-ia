import {
    getLembreteDiarioHora,
    isLembreteDiarioEnabled,
} from '../config/lembrete-diario';
import { AppError } from '../lib/app-error';
import { getLembreteAgendamentoRepository } from '../repositories/lembrete-agendamento.repository';
import { chaveDataEmBrasilia } from '../utils/dia-semana';
import { describeSafeError } from '../whatsapp/audio-error';
import { isLembreteDiarioAtivoPara } from '../whatsapp/config';
import { addToHistory } from './gemini.service';
import {
    enviarLembreteAgendamento,
    montarTextoLembrete,
} from './lembrete-agendamento.service';

const HORA_MS = 60 * 60 * 1000;
const DIA_MS = 24 * HORA_MS;
/** Reinício dentro da janela retoma o que faltou; depois dela, não envia mais. */
const JANELA_MS = HORA_MS;
const NOVA_TENTATIVA_MS = 5 * 60 * 1000;

const MOTIVOS_PULADOS = new Set([
    'AGENDAMENTO_NAO_ENCONTRADO',
    'AGENDAMENTO_NAO_ATIVO',
    'LEMBRETE_PENDENTE',
    'LEMBRETE_JA_ENVIADO',
    'NUMERO_IGNORADO',
    'FORA_DA_ALLOWLIST',
    'TELEFONE_INVALIDO',
]);

function inicioDoDia(instante: Date): Date {
    return new Date(`${chaveDataEmBrasilia(instante)}T00:00:00-03:00`);
}

function horarioDeEnvio(agora: Date): Date {
    return new Date(
        inicioDoDia(agora).getTime() + getLembreteDiarioHora() * HORA_MS,
    );
}

/** Envia os lembretes de amanhã. A reserva no banco impede envio em dobro. */
export async function enviarLembretesDeAmanha(
    agora: Date,
    deveParar: () => boolean = () => false,
): Promise<void> {
    const amanha = new Date(inicioDoDia(agora).getTime() + DIA_MS);
    const agendamentos =
        await getLembreteAgendamentoRepository().listarParaLembreteDiario(
            amanha,
            new Date(amanha.getTime() + DIA_MS),
        );

    let enviados = 0;
    let pulados = 0;
    let falhas = 0;
    for (const agendamento of agendamentos) {
        if (deveParar()) break;
        const { telefone } = agendamento.cliente;
        if (!isLembreteDiarioAtivoPara(telefone)) {
            pulados += 1;
            continue;
        }
        try {
            await enviarLembreteAgendamento(agendamento.id);
            enviados += 1;
            addToHistory(telefone, 'model', montarTextoLembrete(agendamento));
        } catch (error) {
            const motivo =
                error instanceof AppError ? error.details?.motivo : undefined;
            if (typeof motivo === 'string' && MOTIVOS_PULADOS.has(motivo)) {
                pulados += 1;
                continue;
            }
            falhas += 1;
            console.error('[LEMBRETE DIARIO] falha_envio', {
                agendamentoId: agendamento.id,
                motivo,
                erro: describeSafeError(error),
            });
        }
    }
    console.info('[LEMBRETE DIARIO] ciclo_finalizado', {
        candidatos: agendamentos.length,
        enviados,
        pulados,
        falhas,
    });
}

/** Dorme até o próximo horário de envio, para não manter o banco acordado. */
export function iniciarJobLembreteDiario(): () => void {
    if (!isLembreteDiarioEnabled()) {
        return () => undefined;
    }

    let timer: NodeJS.Timeout | undefined;
    let parado = false;

    const armar = (espera: number): void => {
        if (parado) return;
        timer = setTimeout(() => void rodar(), espera);
        timer.unref();
    };

    async function rodar(): Promise<void> {
        const agora = new Date();
        const inicio = horarioDeEnvio(agora).getTime();
        const fim = inicio + JANELA_MS;
        if (agora.getTime() < inicio) {
            armar(inicio - agora.getTime());
            return;
        }
        if (agora.getTime() < fim) {
            try {
                await enviarLembretesDeAmanha(
                    agora,
                    () => parado || Date.now() >= fim,
                );
            } catch (error) {
                console.error('[LEMBRETE DIARIO] falha_ciclo', {
                    erro: describeSafeError(error),
                });
                armar(NOVA_TENTATIVA_MS);
                return;
            }
        }
        armar(Math.max(0, inicio + DIA_MS - Date.now()));
    }

    void rodar();
    return () => {
        parado = true;
        clearTimeout(timer);
    };
}
