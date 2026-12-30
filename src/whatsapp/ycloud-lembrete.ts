import type { LembreteButtonAction } from './types';

export const LEMBRETE_TEMPLATE_NOME = 'lembrete_agendamento_v2';
/** Com o botão Cancelar; usado quando o lembrete diário está ativo para o telefone. */
export const LEMBRETE_TEMPLATE_NOME_COM_CANCELAR = 'lembrete_agendamento_v3';
export const LEMBRETE_TEMPLATE_IDIOMA = 'pt_BR';
export const LEMBRETE_TEXTO_CONFIRMAR = 'Certo! Estaremos no seu aguardo!';
export const LEMBRETE_TEXTO_CONFIRMAR_AMANHA = 'Te esperamos amanhã!';
export const LEMBRETE_TEXTO_CONFIRMAR_HOJE = 'Te esperamos hoje!';
export const LEMBRETE_TEXTO_CANCELAR_DIGITANDO =
    'Para desmarcar, me escreva: quero desmarcar meu horário.';
export const LEMBRETE_TEXTO_REMARCAR =
    'Tudo bem, deseja remarcar para o mesmo serviço? E para qual dia?';
export const LEMBRETE_TEXTO_INATIVO = 'Esse agendamento não está mais ativo.';

export function criarPayloadLembrete(
    action: LembreteButtonAction['action'],
    agendamentoId: string,
): string {
    return `lembrete:${action}:${agendamentoId}`;
}

export function resolverAcaoBotaoLembrete(
    payload: string | null,
): LembreteButtonAction | null {
    const match = payload
        ?.trim()
        .match(/^lembrete:(confirmar|remarcar|cancelar):([\w-]+)$/);
    if (!match) {
        return null;
    }

    return {
        type: 'lembrete',
        action: match[1],
        agendamentoId: match[2]!,
    } as LembreteButtonAction;
}
