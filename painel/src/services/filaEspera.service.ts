import { ApiError, type ApiErrorBody } from './agendamentos.service.js';
import { apiFetch } from './api.js';

export type PeriodoFilaEspera = 'MANHA' | 'TARDE' | 'NOITE' | 'QUALQUER';

export interface EntradaFilaEspera {
    id: string;
    /** YYYY-MM-DD */
    data: string;
    periodo: PeriodoFilaEspera;
    nomeCliente: string;
    telefone: string;
    servico: string;
    criadoEm: string;
    oferta: { inicio: string; expiraEm: string } | null;
}

async function garantirSucesso(response: Response): Promise<void> {
    if (response.ok) return;
    const body = (await response
        .json()
        .catch(() => null)) as ApiErrorBody | null;
    throw new ApiError(
        body?.message ?? 'Erro ao processar requisição.',
        response.status,
        body,
    );
}

export async function listarFilaEspera(): Promise<EntradaFilaEspera[]> {
    const response = await apiFetch('/api/fila-espera');
    await garantirSucesso(response);
    return (await response.json()) as EntradaFilaEspera[];
}

/**
 * Para as telas de agendamento, a fila é só um complemento: se a consulta
 * falhar, elas seguem sem a opção de oferecer a vaga.
 */
export async function listarFilaEsperaOuVazia(): Promise<EntradaFilaEspera[]> {
    try {
        const fila = await listarFilaEspera();
        return Array.isArray(fila) ? fila : [];
    } catch {
        return [];
    }
}

export async function removerDaFilaEspera(id: string): Promise<void> {
    const response = await apiFetch(
        `/api/fila-espera/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
    );
    await garantirSucesso(response);
}
