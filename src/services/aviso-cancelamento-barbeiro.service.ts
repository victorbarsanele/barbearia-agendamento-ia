import { formatInTimeZone } from 'date-fns-tz';
import { getAvisoCancelamentoConfig } from '../config/agendamento';
import { nomeDoAtendimento } from '../utils/servico-adicional';
import { validarTelefoneCelularBrasileiro } from '../utils/telefone';
import { getWhatsAppAllowlist } from '../whatsapp/allowlist';
import { describeSafeError } from '../whatsapp/audio-error';
import { canonicalizeYCloudPhone } from '../whatsapp/ycloud-inbound.adapter';
import { TIME_ZONE } from './horario-funcionamento';
import { enviarNotificacaoWhatsApp } from './whatsapp-notification.service';

interface AgendamentoCancelado {
    id: string;
    dataHoraInicio: Date;
    cliente: { nome: string };
    servico: { nome: string };
    servicoAdicional?: { nome: string } | null;
}

type DestinoAviso =
    | { telefone: string }
    | { motivo: 'sem_telefone' | 'telefone_invalido' | 'fora_da_allowlist' };

function resolverDestino(): DestinoAviso {
    const configurado = process.env.BARBER_PHONE?.trim();
    if (!configurado) {
        return { motivo: 'sem_telefone' };
    }

    const telefone = canonicalizeYCloudPhone(configurado);
    if (!telefone || !validarTelefoneCelularBrasileiro(telefone)) {
        return { motivo: 'telefone_invalido' };
    }

    const allowlist = getWhatsAppAllowlist();
    if (allowlist.active && !allowlist.phones.has(telefone)) {
        return { motivo: 'fora_da_allowlist' };
    }

    return { telefone };
}

function logFalha(agendamentoId: string, error: unknown): void {
    console.error('[WHATSAPP] aviso_cancelamento_barbeiro_falhou', {
        agendamentoId,
        erro: describeSafeError(error),
    });
}

/**
 * Avisa o barbeiro quando o cliente desmarca pelo bot em cima da hora.
 * Chamar só depois do cancelamento gravado, e só nos fluxos do cliente: o painel
 * usa o mesmo `agendamentoService.cancelar` e não deve gerar aviso.
 * Não bloqueia nem lança: falha aqui não pode virar falha de cancelamento.
 */
export function avisarBarbeiroCancelamento(
    agendamento: AgendamentoCancelado,
): void {
    try {
        const config = getAvisoCancelamentoConfig();
        if (!config.ativo) {
            return;
        }

        const inicio = new Date(agendamento.dataHoraInicio);
        const antecedenciaMs = inicio.getTime() - Date.now();
        if (antecedenciaMs > config.limiteMinutos * 60_000) {
            return;
        }
        const antecedenciaMin = Math.max(
            1,
            Math.floor(antecedenciaMs / 60_000),
        );

        const destino = resolverDestino();
        if ('motivo' in destino) {
            console.info('[WHATSAPP] aviso_cancelamento_barbeiro_pulado', {
                agendamentoId: agendamento.id,
                motivo: destino.motivo,
                antecedenciaMin,
            });
            return;
        }

        void enviarNotificacaoWhatsApp(
            'cancelamento_ultima_hora',
            destino.telefone,
            {
                nomeCliente: agendamento.cliente.nome,
                servicos: nomeDoAtendimento(
                    agendamento.servico,
                    agendamento.servicoAdicional,
                ),
                horario: formatInTimeZone(inicio, TIME_ZONE, 'HH:mm'),
                minutos: String(antecedenciaMin),
            },
        )
            .then(() => {
                console.info('[WHATSAPP] aviso_cancelamento_barbeiro_enviado', {
                    agendamentoId: agendamento.id,
                    antecedenciaMin,
                    telefoneFinal: destino.telefone.slice(-4),
                });
            })
            .catch((error: unknown) => logFalha(agendamento.id, error));
    } catch (error) {
        logFalha(agendamento.id, error);
    }
}
