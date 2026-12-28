export type EventoFilaEspera =
    /** Um intervalo da agenda foi liberado e deve ser oferecido à fila. */
    | { tipo: 'vaga-aberta'; inicio: Date; fim: Date }
    /** Uma oferta foi resolvida: o motor deve seguir para o próximo da fila. */
    | { tipo: 'avaliar' };

const observadores = new Set<(evento: EventoFilaEspera) => void>();

export function observarFilaEspera(
    observador: (evento: EventoFilaEspera) => void,
): () => void {
    observadores.add(observador);
    return () => observadores.delete(observador);
}

/**
 * Sem observador (fila desligada), não faz nada. Não lança: falha na fila não
 * pode virar falha do cancelamento ou da remarcação que liberou o horário.
 */
export function notificarFilaEspera(evento: EventoFilaEspera): void {
    for (const observador of observadores) {
        try {
            observador(evento);
        } catch {
            console.error('[FILA ESPERA] Falha ao notificar evento.', {
                tipo: evento.tipo,
            });
        }
    }
}
