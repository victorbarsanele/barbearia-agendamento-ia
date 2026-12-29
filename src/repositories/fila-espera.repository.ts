import {
    Prisma,
    StatusAgendamento,
    StatusEntradaFilaEspera,
    StatusOfertaFilaEspera,
    StatusVagaFilaEspera,
    type PeriodoFilaEspera,
    type PrismaClient,
} from '@prisma/client';
import { isFilaEsperaEnabled } from '../config/fila-espera';
import { bloquearDiasAgendaNaTransacao } from './agendamento.repository';

const incluirServicos = {
    servico: { select: { nome: true, duracaoMinutos: true } },
    servicoAdicional: { select: { nome: true } },
} satisfies Prisma.EntradaFilaEsperaInclude;

const incluirEntrada = {
    entrada: { include: incluirServicos },
} satisfies Prisma.OfertaFilaEsperaInclude;

export type EntradaFila = Prisma.EntradaFilaEsperaGetPayload<{
    include: typeof incluirServicos;
}>;
export type OfertaFila = Prisma.OfertaFilaEsperaGetPayload<{
    include: typeof incluirEntrada;
}>;
export interface VagaFila {
    id: string;
    inicio: Date;
    fim: Date;
}

export interface NovaEntradaFila {
    telefone: string;
    nomeCliente: string;
    servicoId: string;
    servicoAdicionalId?: string | null;
    /** YYYY-MM-DD */
    data: string;
    periodo: PeriodoFilaEspera;
}

export type ResultadoNovaEntrada =
    | { resultado: 'criada' | 'atualizada'; entrada: EntradaFila }
    | { resultado: 'limite' };

export interface ReservaFila {
    id: string;
    status: StatusAgendamento;
    dataHoraInicio: Date;
    dataHoraFim: Date;
}

/** Ofertas que ainda impedem outra oferta da mesma vaga ou para a mesma entrada. */
const EM_ABERTO: StatusOfertaFilaEspera[] = [
    StatusOfertaFilaEspera.ABERTA,
    StatusOfertaFilaEspera.ESCOLHENDO_TROCA,
    StatusOfertaFilaEspera.CONFIRMANDO,
];
/** Ofertas que esperam o cliente e, por isso, seguram o horário no bot. */
const RESERVANDO: StatusOfertaFilaEspera[] = [
    StatusOfertaFilaEspera.ABERTA,
    StatusOfertaFilaEspera.ESCOLHENDO_TROCA,
];

export function dataParaBanco(data: string): Date {
    return new Date(`${data}T00:00:00.000Z`);
}

export function dataDoBanco(data: Date): string {
    return data.toISOString().slice(0, 10);
}

function ehViolacaoDeUnicidade(error: unknown): boolean {
    return (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
    );
}

export class FilaEsperaRepository {
    private clientPromise?: Promise<PrismaClient>;

    constructor(private readonly injectedClient?: PrismaClient) {}

    private async getPrisma(): Promise<PrismaClient> {
        if (this.injectedClient) {
            return this.injectedClient;
        }
        this.clientPromise ??= import('../lib/prisma').then(
            (module) => module.default,
        );
        return this.clientPromise;
    }

    /** Entrar de novo no mesmo dia e serviço só troca o período e mantém o lugar. */
    async entrar(
        nova: NovaEntradaFila,
        maximoAtivas: number,
    ): Promise<ResultadoNovaEntrada> {
        const prisma = await this.getPrisma();
        const data = dataParaBanco(nova.data);
        return prisma.$transaction(async (tx) => {
            // Serializa por telefone: o limite não pode ser furado por dois cliques.
            await tx.$executeRaw(
                Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`fila:${nova.telefone}`}))`,
            );
            const ativas = await tx.entradaFilaEspera.findMany({
                where: {
                    telefone: nova.telefone,
                    status: StatusEntradaFilaEspera.ATIVA,
                },
                select: { id: true, data: true, servicoId: true },
            });
            const existente = ativas.find(
                (item) =>
                    item.servicoId === nova.servicoId &&
                    item.data.getTime() === data.getTime(),
            );
            if (existente) {
                return {
                    resultado: 'atualizada' as const,
                    entrada: await tx.entradaFilaEspera.update({
                        where: { id: existente.id },
                        data: {
                            periodo: nova.periodo,
                            servicoAdicionalId: nova.servicoAdicionalId ?? null,
                        },
                        include: incluirServicos,
                    }),
                };
            }
            if (ativas.length >= maximoAtivas) {
                return { resultado: 'limite' as const };
            }
            return {
                resultado: 'criada' as const,
                entrada: await tx.entradaFilaEspera.create({
                    data: { ...nova, data },
                    include: incluirServicos,
                }),
            };
        });
    }

    async listarAtivas(data?: string): Promise<EntradaFila[]> {
        const prisma = await this.getPrisma();
        return prisma.entradaFilaEspera.findMany({
            where: {
                status: StatusEntradaFilaEspera.ATIVA,
                ...(data ? { data: dataParaBanco(data) } : {}),
            },
            include: incluirServicos,
            orderBy: [{ data: 'asc' }, { criadoEm: 'asc' }, { id: 'asc' }],
        });
    }

    /** Entradas ativas com a oferta que ainda espera resposta, se houver. */
    async listarParaPainel(agora: Date, data?: string) {
        const prisma = await this.getPrisma();
        return prisma.entradaFilaEspera.findMany({
            where: {
                status: StatusEntradaFilaEspera.ATIVA,
                ...(data ? { data: dataParaBanco(data) } : {}),
            },
            include: {
                ...incluirServicos,
                ofertas: {
                    where: {
                        status: { in: RESERVANDO },
                        expiraEm: { gt: agora },
                    },
                    select: { inicio: true, expiraEm: true },
                    take: 1,
                },
            },
            orderBy: [{ data: 'asc' }, { criadoEm: 'asc' }, { id: 'asc' }],
        });
    }

    /**
     * Encerra uma entrada ativa e a oferta que ela tiver em aberto. Uma oferta em
     * CONFIRMANDO fica como está: o agendamento já está sendo gravado.
     */
    async encerrarEntrada(
        id: string,
        status: Exclude<StatusEntradaFilaEspera, 'ATIVA'>,
        telefone?: string,
    ): Promise<boolean> {
        const prisma = await this.getPrisma();
        return prisma.$transaction(async (tx) => {
            const { count } = await tx.entradaFilaEspera.updateMany({
                where: {
                    id,
                    status: StatusEntradaFilaEspera.ATIVA,
                    ...(telefone ? { telefone } : {}),
                },
                data: { status },
            });
            if (count === 0) {
                return false;
            }
            await tx.ofertaFilaEspera.updateMany({
                where: { entradaId: id, status: { in: RESERVANDO } },
                data: { status: StatusOfertaFilaEspera.RECUSADA },
            });
            return true;
        });
    }

    async expirarEntradasAntesDe(hoje: string): Promise<number> {
        const prisma = await this.getPrisma();
        const { count } = await prisma.entradaFilaEspera.updateMany({
            where: {
                status: StatusEntradaFilaEspera.ATIVA,
                data: { lt: dataParaBanco(hoje) },
            },
            data: { status: StatusEntradaFilaEspera.EXPIRADA },
        });
        return count;
    }

    async registrarVaga(inicio: Date, fim: Date): Promise<void> {
        const prisma = await this.getPrisma();
        await prisma.vagaFilaEspera.create({ data: { inicio, fim } });
    }

    async listarVagasAbertas(): Promise<VagaFila[]> {
        const prisma = await this.getPrisma();
        return prisma.vagaFilaEspera.findMany({
            where: { status: StatusVagaFilaEspera.ABERTA },
            select: { id: true, inicio: true, fim: true },
            orderBy: [{ inicio: 'asc' }, { criadoEm: 'asc' }],
        });
    }

    async encerrarVaga(id: string): Promise<void> {
        const prisma = await this.getPrisma();
        await prisma.vagaFilaEspera.update({
            where: { id },
            data: { status: StatusVagaFilaEspera.ENCERRADA },
        });
    }

    async listarOfertasDaVaga(
        vagaId: string,
    ): Promise<Array<{ entradaId: string; emAberto: boolean }>> {
        const prisma = await this.getPrisma();
        const ofertas = await prisma.ofertaFilaEspera.findMany({
            where: { vagaId },
            select: { entradaId: true, status: true },
        });
        return ofertas.map(({ entradaId, status }) => ({
            entradaId,
            emAberto: EM_ABERTO.includes(status),
        }));
    }

    async entradaTemOfertaEmAberto(entradaId: string): Promise<boolean> {
        const prisma = await this.getPrisma();
        return (
            (await prisma.ofertaFilaEspera.count({
                where: { entradaId, status: { in: EM_ABERTO } },
            })) > 0
        );
    }

    /**
     * Cria a oferta com o dia da agenda travado, o mesmo lock que as gravações de
     * agendamento usam. Devolve null se o horário deixou de estar livre.
     */
    async criarOferta(oferta: {
        vagaId: string;
        entradaId: string;
        inicio: Date;
        fim: Date;
        expiraEm: Date;
        agora: Date;
    }): Promise<{ id: string } | null> {
        const prisma = await this.getPrisma();
        const { agora, ...dados } = oferta;
        try {
            return await prisma.$transaction(async (tx) => {
                await bloquearDiasAgendaNaTransacao(tx, [oferta.inicio]);
                const [ocupados, reservados, ativa] = await Promise.all([
                    tx.agendamento.count({
                        where: {
                            status: { not: StatusAgendamento.CANCELADO },
                            dataHoraInicio: { lt: oferta.fim },
                            dataHoraFim: { gt: oferta.inicio },
                        },
                    }),
                    tx.ofertaFilaEspera.count({
                        where: {
                            status: { in: RESERVANDO },
                            expiraEm: { gt: agora },
                            inicio: { lt: oferta.fim },
                            fim: { gt: oferta.inicio },
                        },
                    }),
                    tx.entradaFilaEspera.count({
                        where: {
                            id: oferta.entradaId,
                            status: StatusEntradaFilaEspera.ATIVA,
                        },
                    }),
                ]);
                if (ocupados > 0 || reservados > 0 || ativa === 0) {
                    return null;
                }
                return tx.ofertaFilaEspera.create({
                    data: dados,
                    select: { id: true },
                });
            });
        } catch (error) {
            if (ehViolacaoDeUnicidade(error)) {
                return null;
            }
            throw error;
        }
    }

    async registrarEnvio(id: string, providerMessageId: string): Promise<void> {
        const prisma = await this.getPrisma();
        await prisma.ofertaFilaEspera.update({
            where: { id },
            data: { providerMessageId },
        });
    }

    async obterOferta(id: string): Promise<OfertaFila | null> {
        const prisma = await this.getPrisma();
        return prisma.ofertaFilaEspera.findUnique({
            where: { id },
            include: incluirEntrada,
        });
    }

    async obterOfertaAguardando(
        telefone: string,
        agora: Date,
    ): Promise<OfertaFila | null> {
        const prisma = await this.getPrisma();
        return prisma.ofertaFilaEspera.findFirst({
            where: {
                status: StatusOfertaFilaEspera.ABERTA,
                expiraEm: { gt: agora },
                entrada: { telefone },
            },
            include: incluirEntrada,
            orderBy: { criadoEm: 'desc' },
        });
    }

    /** Transição condicional: só um clique (ou o job) consegue mudar o estado. */
    async transicionarOferta(
        id: string,
        de: StatusOfertaFilaEspera[],
        para: StatusOfertaFilaEspera,
        opcoes: { venceDepoisDe?: Date; expiraEm?: Date } = {},
    ): Promise<boolean> {
        const prisma = await this.getPrisma();
        const { count } = await prisma.ofertaFilaEspera.updateMany({
            where: {
                id,
                status: { in: de },
                ...(opcoes.venceDepoisDe
                    ? { expiraEm: { gt: opcoes.venceDepoisDe } }
                    : {}),
            },
            data: {
                status: para,
                ...(opcoes.expiraEm ? { expiraEm: opcoes.expiraEm } : {}),
            },
        });
        return count === 1;
    }

    async concluirAceite(ofertaId: string, entradaId: string): Promise<void> {
        const prisma = await this.getPrisma();
        await prisma.$transaction([
            prisma.ofertaFilaEspera.update({
                where: { id: ofertaId },
                data: { status: StatusOfertaFilaEspera.ACEITA },
            }),
            prisma.entradaFilaEspera.update({
                where: { id: entradaId },
                data: { status: StatusEntradaFilaEspera.ATENDIDA },
            }),
        ]);
    }

    /**
     * Expira ofertas vencidas. Só conta como ignorada a oferta sem resposta: quem
     * aceitou e não terminou de escolher a troca não perde o lugar por isso.
     */
    async expirarOfertas(agora: Date, maximoIgnoradas: number): Promise<number> {
        const prisma = await this.getPrisma();
        const vencidas = await prisma.ofertaFilaEspera.findMany({
            where: { status: { in: RESERVANDO }, expiraEm: { lte: agora } },
            select: { id: true, entradaId: true, status: true },
        });
        let expiradas = 0;
        for (const oferta of vencidas) {
            await prisma.$transaction(async (tx) => {
                const { count } = await tx.ofertaFilaEspera.updateMany({
                    where: {
                        id: oferta.id,
                        status: oferta.status,
                        expiraEm: { lte: agora },
                    },
                    data: { status: StatusOfertaFilaEspera.EXPIRADA },
                });
                if (count === 0) {
                    return;
                }
                expiradas += 1;
                if (oferta.status !== StatusOfertaFilaEspera.ABERTA) {
                    return;
                }
                const entrada = await tx.entradaFilaEspera.update({
                    where: { id: oferta.entradaId },
                    data: { ofertasIgnoradas: { increment: 1 } },
                    select: { ofertasIgnoradas: true },
                });
                if (entrada.ofertasIgnoradas >= maximoIgnoradas) {
                    await tx.entradaFilaEspera.updateMany({
                        where: {
                            id: oferta.entradaId,
                            status: StatusEntradaFilaEspera.ATIVA,
                        },
                        data: { status: StatusEntradaFilaEspera.REMOVIDA },
                    });
                }
            });
        }
        return expiradas;
    }

    /** CONFIRMANDO parado indica processo encerrado no meio do aceite. */
    async liberarConfirmacoesParadas(antesDe: Date): Promise<number> {
        const prisma = await this.getPrisma();
        const { count } = await prisma.ofertaFilaEspera.updateMany({
            where: {
                status: StatusOfertaFilaEspera.CONFIRMANDO,
                atualizadoEm: { lt: antesDe },
            },
            data: { status: StatusOfertaFilaEspera.FALHOU },
        });
        return count;
    }

    async listarPrazosEmAberto(): Promise<
        Array<{ status: StatusOfertaFilaEspera; expiraEm: Date; atualizadoEm: Date }>
    > {
        const prisma = await this.getPrisma();
        return prisma.ofertaFilaEspera.findMany({
            where: { status: { in: EM_ABERTO } },
            select: { status: true, expiraEm: true, atualizadoEm: true },
        });
    }

    async listarReservas(
        inicio: Date,
        fim: Date,
        agora: Date,
    ): Promise<ReservaFila[]> {
        const prisma = await this.getPrisma();
        const ofertas = await prisma.ofertaFilaEspera.findMany({
            where: {
                status: { in: RESERVANDO },
                expiraEm: { gt: agora },
                inicio: { lt: fim },
                fim: { gt: inicio },
            },
            select: { id: true, inicio: true, fim: true },
        });
        return ofertas.map((oferta) => ({
            id: `fila:${oferta.id}`,
            status: StatusAgendamento.AGENDADO,
            dataHoraInicio: oferta.inicio,
            dataHoraFim: oferta.fim,
        }));
    }
}

let repository = new FilaEsperaRepository();

export function getFilaEsperaRepository(): FilaEsperaRepository {
    return repository;
}

export function setFilaEsperaRepository(next: FilaEsperaRepository): void {
    repository = next;
}

/**
 * Horários seguros por ofertas em aberto, no formato de agendamento usado pelo
 * cálculo de disponibilidade. Com a fila desligada, não consulta o banco.
 */
export async function listarReservasDaFila(
    inicio: Date,
    fim: Date,
    agora = new Date(),
): Promise<ReservaFila[]> {
    return isFilaEsperaEnabled()
        ? getFilaEsperaRepository().listarReservas(inicio, fim, agora)
        : [];
}
