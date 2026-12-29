import type { FilaEsperaButtonAction } from './types';
import type { YCloudTemplateButtonComponent } from './ycloud-outbound.adapter';

/**
 * Template aprovado na Meta (pt_BR), com os botões "Quero a vaga", "Agora não" e
 * "Sair da fila", nesta ordem:
 *
 * Abriu uma vaga na Barbearia Léo Almeida: {{1}}, em {{2}}. Você está na fila de
 * espera desse dia. Responda até {{3}} para garantir o horário.
 */
export const FILA_ESPERA_TEMPLATE_NOME = 'oferta_fila_espera';

const ACOES = ['quero', 'nao', 'sair'] as const;

export function criarPayloadFilaEspera(
    action: FilaEsperaButtonAction['action'],
    ofertaId: string,
): string {
    return `fila:${action}:${ofertaId}`;
}

export function montarBotoesTemplateFilaEspera(
    ofertaId: string,
): YCloudTemplateButtonComponent[] {
    return ACOES.map((action, index) => ({
        type: 'button',
        sub_type: 'quick_reply',
        index: index as 0 | 1 | 2,
        parameters: [
            {
                type: 'payload',
                payload: criarPayloadFilaEspera(action, ofertaId),
            },
        ],
    }));
}

export function resolverAcaoBotaoFilaEspera(
    payload: string | null,
): FilaEsperaButtonAction | null {
    const match = payload?.trim().match(/^fila:(quero|nao|sair):([\w-]+)$/);
    return match
        ? {
              type: 'fila-espera',
              action: match[1] as FilaEsperaButtonAction['action'],
              ofertaId: match[2]!,
          }
        : null;
}
