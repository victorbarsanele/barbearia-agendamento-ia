export const COMPROVANTE_TIPOS = [
    'comprovante_pix',
    'referencia_corte',
    'outro',
] as const;

export type ComprovanteTipo = (typeof COMPROVANTE_TIPOS)[number];

export type ClassificacaoComprovante =
    | { ok: true; tipo: ComprovanteTipo; confianca: number }
    | { ok: false };

export const LIMIAR_CONFIANCA_COMPROVANTE = 0.85;

export const MIME_TYPES_COMPROVANTE = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/pdf',
]);

export function validarClassificacaoComprovante(
    parsed: unknown,
): ClassificacaoComprovante {
    if (typeof parsed !== 'object' || parsed === null) {
        return { ok: false };
    }

    const { tipo, confianca } = parsed as Record<string, unknown>;
    if (
        typeof tipo !== 'string' ||
        !(COMPROVANTE_TIPOS as readonly string[]).includes(tipo) ||
        typeof confianca !== 'number' ||
        !Number.isFinite(confianca) ||
        confianca < 0 ||
        confianca > 1
    ) {
        return { ok: false };
    }

    return { ok: true, tipo: tipo as ComprovanteTipo, confianca };
}

export function ehComprovanteConfiavel(
    classificacao: ClassificacaoComprovante,
): boolean {
    return (
        classificacao.ok &&
        classificacao.tipo === 'comprovante_pix' &&
        classificacao.confianca >= LIMIAR_CONFIANCA_COMPROVANTE
    );
}

export interface AgendamentoCandidatoAvaliacao {
    id: string;
    dataHoraInicio: Date;
    status: string;
    avaliacaoSolicitadaEm: Date | null;
}

export type ElegibilidadeAvaliacao =
    | { resultado: 'SEM_ELEGIVEL' }
    | { resultado: 'JA_SOLICITADO' }
    | { resultado: 'ELEGIVEL'; ids: string[] };

// Candidatos devem vir restritos ao dia local; aqui entram só os já iniciados (início == agora conta).
export function avaliarElegibilidadeAvaliacao(
    candidatos: readonly AgendamentoCandidatoAvaliacao[],
    agora: Date,
): ElegibilidadeAvaliacao {
    const iniciados = candidatos.filter(
        (item) =>
            item.status !== 'CANCELADO' &&
            item.dataHoraInicio.getTime() <= agora.getTime(),
    );

    if (iniciados.length === 0) {
        return { resultado: 'SEM_ELEGIVEL' };
    }
    if (iniciados.some((item) => item.avaliacaoSolicitadaEm !== null)) {
        return { resultado: 'JA_SOLICITADO' };
    }

    return { resultado: 'ELEGIVEL', ids: iniciados.map((item) => item.id) };
}
