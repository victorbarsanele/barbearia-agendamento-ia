const HORA_PADRAO = 21;

export function isLembreteDiarioEnabled(): boolean {
    return process.env.LEMBRETE_DIARIO_ENABLED === 'true';
}

/** Hora do envio em Brasília. */
export function getLembreteDiarioHora(): number {
    const recebido = process.env.LEMBRETE_DIARIO_HORA?.trim();
    if (!recebido) {
        return HORA_PADRAO;
    }
    const hora = Number(recebido);
    if (!/^\d+$/.test(recebido) || hora > 23) {
        throw new Error(
            'LEMBRETE_DIARIO_HORA inválida: informe um inteiro entre 0 e 23.',
        );
    }
    return hora;
}

export function validarLembreteDiarioConfig(): void {
    getLembreteDiarioHora();
}
