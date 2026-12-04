import { EstadoEscalonamento, Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';

export interface EscalationState {
    telefone: string;
    estado: EstadoEscalonamento;
    motivo: string | null;
    escaladoEm: Date | null;
    avisoEsperaEnviadoEm: Date | null;
    avisoMidiaEnviadoEm: Date | null;
    janelaInicioEm: Date | null;
    janelaContador: number;
    bloqueadoAte: Date | null;
    avisoLimiteEnviadoEm: Date | null;
    diaLocal: string | null;
    contadorDiario: number;
    humanoUltimaMensagemEm: Date | null;
    expiraEm: Date | null;
    atualizadoEm: Date;
}

export interface EscalationStateRepository {
    obter(telefone: string, agora: Date): Promise<EscalationState | null>;
    escalar(
        telefone: string,
        motivo: string,
        escaladoEm: Date,
        expiraEm: Date,
    ): Promise<{ estado: EscalationState; novaEscalada: boolean }>;
    reivindicarAviso(
        telefone: string,
        agora: Date,
    ): Promise<{ reivindicado: boolean; reivindicadoEm: Date }>;
    liberarAviso(telefone: string, reivindicadoEm: Date): Promise<void>;
    reivindicarAvisoMidia(
        telefone: string,
        agora: Date,
        cooldownMs: number,
    ): Promise<{ reivindicado: boolean; reivindicadoEm: Date }>;
    liberarAvisoMidia(telefone: string, reivindicadoEm: Date): Promise<void>;
    consumirOrcamentoClassificacaoMidia(
        telefone: string,
        input: OrcamentoClassificacaoMidiaInput,
    ): Promise<boolean>;
    contabilizarMensagemBot(
        telefone: string,
        input: IncomingMessageRateLimitInput,
    ): Promise<IncomingMessageRateLimitDecision>;
    liberarAvisoLimite(telefone: string, reivindicadoEm: Date): Promise<void>;
    registrarRespostaHumana(
        telefone: string,
        mensagemEm: Date,
        agora: Date,
        ttlMs: number,
    ): Promise<EscalationState>;
    registrarRespostaHumanaIdempotente(
        provedor: string,
        messageId: string,
        telefone: string,
        mensagemEm: Date,
        agora: Date,
        ttlMs: number,
    ): Promise<{ duplicado: boolean; estado: EscalationState | null }>;
}

export interface OrcamentoClassificacaoMidiaInput {
    agora: Date;
    windowMs: number;
    maxClassificacoes: number;
}

export interface IncomingMessageRateLimitInput {
    agora: Date;
    diaLocal: string;
    windowMs: number;
    maxMessages: number;
    softblockMs: number;
    dailyMaxMessages: number;
    contabilizarNaJanela?: boolean;
}

export interface IncomingMessageRateLimitDecision {
    resultado:
        | 'PERMITIDO'
        | 'BLOQUEADO_SILENCIO'
        | 'BLOQUEADO_PRIMEIRO_AVISO'
        | 'TETO_DIARIO'
        | 'NAO_APLICAVEL';
    janelaContador: number | null;
    contadorDiario: number | null;
    diaLocal: string | null;
    bloqueadoAte: Date | null;
}

function toState(value: {
    telefone: string;
    estado: EstadoEscalonamento;
    motivo: string | null;
    escaladoEm: Date | null;
    avisoEsperaEnviadoEm: Date | null;
    avisoMidiaEnviadoEm: Date | null;
    janelaInicioEm: Date | null;
    janelaContador: number;
    bloqueadoAte: Date | null;
    avisoLimiteEnviadoEm: Date | null;
    diaLocal: string | null;
    contadorDiario: number;
    humanoUltimaMensagemEm: Date | null;
    expiraEm: Date | null;
    atualizadoEm: Date;
}): EscalationState {
    return value;
}

export class PrismaEscalationStateRepository implements EscalationStateRepository {
    private readonly injectedClient?: PrismaClient;
    private clientPromise?: Promise<PrismaClient>;

    constructor(client?: PrismaClient) {
        this.injectedClient = client;
    }

    private async getPrisma(): Promise<PrismaClient> {
        if (this.injectedClient) {
            return this.injectedClient;
        }
        this.clientPromise ??= import('../lib/prisma').then(
            (module) => module.default,
        );
        return this.clientPromise;
    }

    async obter(
        telefone: string,
        agora: Date,
    ): Promise<EscalationState | null> {
        const prisma = await this.getPrisma();
        const state = await prisma.escalonamentoWhatsApp.findUnique({
            where: { telefone },
        });

        if (!state) {
            return null;
        }

        if (
            state.estado === EstadoEscalonamento.HUMANO_ATIVO &&
            state.expiraEm !== null &&
            state.expiraEm < agora
        ) {
            const expired = await prisma.escalonamentoWhatsApp.update({
                where: { telefone },
                data: {
                    estado: EstadoEscalonamento.BOT,
                    humanoUltimaMensagemEm: null,
                    expiraEm: null,
                },
            });
            return toState(expired);
        }

        if (
            state.estado === EstadoEscalonamento.ESCALADO &&
            state.expiraEm !== null &&
            state.expiraEm < agora
        ) {
            const expired = await prisma.escalonamentoWhatsApp.update({
                where: { telefone },
                data: {
                    estado: EstadoEscalonamento.BOT,
                    motivo: null,
                    avisoEsperaEnviadoEm: null,
                    expiraEm: null,
                },
            });
            return toState(expired);
        }

        return toState(state);
    }

    async registrarRespostaHumana(
        telefone: string,
        mensagemEm: Date,
        agora: Date,
        ttlMs: number,
    ): Promise<EscalationState> {
        const prisma = await this.getPrisma();
        const state = await prisma.escalonamentoWhatsApp.upsert({
            where: { telefone },
            create: {
                telefone,
                estado: EstadoEscalonamento.HUMANO_ATIVO,
                humanoUltimaMensagemEm: mensagemEm,
                expiraEm: new Date(agora.getTime() + ttlMs),
            },
            update: {
                estado: EstadoEscalonamento.HUMANO_ATIVO,
                humanoUltimaMensagemEm: mensagemEm,
                expiraEm: new Date(agora.getTime() + ttlMs),
            },
        });
        return toState(state);
    }

    async registrarRespostaHumanaIdempotente(
        provedor: string,
        messageId: string,
        telefone: string,
        mensagemEm: Date,
        agora: Date,
        ttlMs: number,
    ): Promise<{ duplicado: boolean; estado: EscalationState | null }> {
        const prisma = await this.getPrisma();
        return prisma.$transaction(async (tx) => {
            const inserted = await tx.mensagemWhatsAppProcessada.createMany({
                data: [{ provedor, idMensagem: messageId }],
                skipDuplicates: true,
            });
            if (inserted.count !== 1) {
                return { duplicado: true, estado: null };
            }

            const state = await tx.escalonamentoWhatsApp.upsert({
                where: { telefone },
                create: {
                    telefone,
                    estado: EstadoEscalonamento.HUMANO_ATIVO,
                    humanoUltimaMensagemEm: mensagemEm,
                    expiraEm: new Date(agora.getTime() + ttlMs),
                },
                update: {
                    estado: EstadoEscalonamento.HUMANO_ATIVO,
                    humanoUltimaMensagemEm: mensagemEm,
                    expiraEm: new Date(agora.getTime() + ttlMs),
                },
            });
            return { duplicado: false, estado: toState(state) };
        });
    }

    async escalar(
        telefone: string,
        motivo: string,
        escaladoEm: Date,
        expiraEm: Date,
    ): Promise<{ estado: EscalationState; novaEscalada: boolean }> {
        const prisma = await this.getPrisma();
        try {
            const created = await prisma.escalonamentoWhatsApp.create({
                data: {
                    telefone,
                    estado: EstadoEscalonamento.ESCALADO,
                    motivo,
                    escaladoEm,
                    expiraEm,
                },
            });
            return { estado: toState(created), novaEscalada: true };
        } catch (error) {
            if (
                !(
                    error instanceof Prisma.PrismaClientKnownRequestError &&
                    error.code === 'P2002'
                )
            ) {
                throw error;
            }
        }

        const claimed = await prisma.escalonamentoWhatsApp.updateMany({
            where: {
                telefone,
                estado: EstadoEscalonamento.BOT,
            },
            data: {
                estado: EstadoEscalonamento.ESCALADO,
                motivo,
                escaladoEm,
                avisoEsperaEnviadoEm: null,
                humanoUltimaMensagemEm: null,
                expiraEm,
            },
        });
        const state = await prisma.escalonamentoWhatsApp.findUniqueOrThrow({
            where: { telefone },
        });
        return {
            estado: toState(state),
            novaEscalada: claimed.count === 1,
        };
    }

    async reivindicarAviso(
        telefone: string,
        agora: Date,
    ): Promise<{ reivindicado: boolean; reivindicadoEm: Date }> {
        const prisma = await this.getPrisma();
        const result = await prisma.escalonamentoWhatsApp.updateMany({
            where: {
                telefone,
                estado: EstadoEscalonamento.ESCALADO,
                avisoEsperaEnviadoEm: null,
            },
            data: { avisoEsperaEnviadoEm: agora },
        });
        return { reivindicado: result.count === 1, reivindicadoEm: agora };
    }

    async liberarAviso(telefone: string, reivindicadoEm: Date): Promise<void> {
        const prisma = await this.getPrisma();
        await prisma.escalonamentoWhatsApp.updateMany({
            where: {
                telefone,
                estado: EstadoEscalonamento.ESCALADO,
                avisoEsperaEnviadoEm: reivindicadoEm,
            },
            data: { avisoEsperaEnviadoEm: null },
        });
    }

    async reivindicarAvisoMidia(
        telefone: string,
        agora: Date,
        cooldownMs: number,
    ): Promise<{ reivindicado: boolean; reivindicadoEm: Date }> {
        // Linha BOT criada por mídia é intencional; leitores não usam existência da linha para escalonar.
        const prisma = await this.getPrisma();
        const limite = new Date(agora.getTime() - cooldownMs);

        try {
            await prisma.escalonamentoWhatsApp.create({
                data: {
                    telefone,
                    avisoMidiaEnviadoEm: agora,
                },
            });
            return { reivindicado: true, reivindicadoEm: agora };
        } catch (error) {
            if (
                !(
                    error instanceof Prisma.PrismaClientKnownRequestError &&
                    error.code === 'P2002'
                )
            ) {
                throw error;
            }
        }

        const result = await prisma.escalonamentoWhatsApp.updateMany({
            where: {
                telefone,
                estado: EstadoEscalonamento.BOT,
                OR: [
                    { avisoMidiaEnviadoEm: null },
                    { avisoMidiaEnviadoEm: { lte: limite } },
                ],
            },
            data: { avisoMidiaEnviadoEm: agora },
        });
        return { reivindicado: result.count === 1, reivindicadoEm: agora };
    }

    async liberarAvisoMidia(
        telefone: string,
        reivindicadoEm: Date,
    ): Promise<void> {
        const prisma = await this.getPrisma();
        await prisma.escalonamentoWhatsApp.updateMany({
            where: {
                telefone,
                avisoMidiaEnviadoEm: reivindicadoEm,
            },
            data: { avisoMidiaEnviadoEm: null },
        });
    }

    async consumirOrcamentoClassificacaoMidia(
        telefone: string,
        input: OrcamentoClassificacaoMidiaInput,
    ): Promise<boolean> {
        const prisma = await this.getPrisma();
        const janelaExpiradaAntesDe = new Date(
            input.agora.getTime() - input.windowMs,
        );
        const rows = await prisma.$queryRaw<Array<{ midiaContador: number }>>(
            Prisma.sql`
            INSERT INTO "escalonamentos_whatsapp" (
                "telefone", "estado", "midiaJanelaInicioEm", "midiaContador", "atualizadoEm"
            )
            VALUES (${telefone}, 'BOT', ${input.agora}, 1, ${input.agora})
            ON CONFLICT ("telefone") DO UPDATE SET
                "midiaJanelaInicioEm" = CASE
                    WHEN "escalonamentos_whatsapp"."midiaJanelaInicioEm" IS NULL
                        OR "escalonamentos_whatsapp"."midiaJanelaInicioEm" <= ${janelaExpiradaAntesDe}
                        THEN ${input.agora}
                    ELSE "escalonamentos_whatsapp"."midiaJanelaInicioEm"
                END,
                "midiaContador" = CASE
                    WHEN "escalonamentos_whatsapp"."midiaJanelaInicioEm" IS NULL
                        OR "escalonamentos_whatsapp"."midiaJanelaInicioEm" <= ${janelaExpiradaAntesDe}
                        THEN 1
                    ELSE "escalonamentos_whatsapp"."midiaContador" + 1
                END,
                "atualizadoEm" = ${input.agora}
            WHERE "escalonamentos_whatsapp"."estado" = 'BOT'
            RETURNING "midiaContador"
        `,
        );

        const row = rows[0];
        return (
            row !== undefined && row.midiaContador <= input.maxClassificacoes
        );
    }

    async contabilizarMensagemBot(
        telefone: string,
        input: IncomingMessageRateLimitInput,
    ): Promise<IncomingMessageRateLimitDecision> {
        const prisma = await this.getPrisma();
        const contabilizarNaJanela = input.contabilizarNaJanela !== false;
        const janelaExpiradaAntesDe = new Date(
            input.agora.getTime() - input.windowMs,
        );
        const novoBloqueioAte = new Date(
            input.agora.getTime() + input.softblockMs,
        );
        const rows = await prisma.$queryRaw<
            Array<{
                janelaContador: number;
                contadorDiario: number;
                bloqueadoAte: Date | null;
            }>
        >(Prisma.sql`
            INSERT INTO "escalonamentos_whatsapp" (
                "telefone", "estado", "janelaInicioEm", "janelaContador",
                "diaLocal", "contadorDiario", "atualizadoEm"
            )
            VALUES (
                ${telefone}, 'BOT',
                ${contabilizarNaJanela ? input.agora : null},
                ${contabilizarNaJanela ? 1 : 0},
                ${input.diaLocal}, 1, ${input.agora}
            )
            ON CONFLICT ("telefone") DO UPDATE SET
                "janelaInicioEm" = CASE
                    WHEN NOT ${contabilizarNaJanela}
                        THEN "escalonamentos_whatsapp"."janelaInicioEm"
                    WHEN "escalonamentos_whatsapp"."bloqueadoAte" > ${input.agora}
                        THEN "escalonamentos_whatsapp"."janelaInicioEm"
                    WHEN "escalonamentos_whatsapp"."janelaInicioEm" IS NULL
                        OR "escalonamentos_whatsapp"."janelaInicioEm" <= ${janelaExpiradaAntesDe}
                        THEN ${input.agora}
                    ELSE "escalonamentos_whatsapp"."janelaInicioEm"
                END,
                "janelaContador" = CASE
                    WHEN NOT ${contabilizarNaJanela}
                        THEN "escalonamentos_whatsapp"."janelaContador"
                    WHEN "escalonamentos_whatsapp"."bloqueadoAte" > ${input.agora}
                        THEN "escalonamentos_whatsapp"."janelaContador"
                    WHEN "escalonamentos_whatsapp"."janelaInicioEm" IS NULL
                        OR "escalonamentos_whatsapp"."janelaInicioEm" <= ${janelaExpiradaAntesDe}
                        THEN 1
                    ELSE "escalonamentos_whatsapp"."janelaContador" + 1
                END,
                "diaLocal" = ${input.diaLocal},
                "contadorDiario" = CASE
                    WHEN "escalonamentos_whatsapp"."diaLocal" IS DISTINCT FROM ${input.diaLocal}
                        THEN 1
                    ELSE "escalonamentos_whatsapp"."contadorDiario" + 1
                END,
                "bloqueadoAte" = CASE
                    WHEN NOT ${contabilizarNaJanela}
                        THEN "escalonamentos_whatsapp"."bloqueadoAte"
                    WHEN "escalonamentos_whatsapp"."bloqueadoAte" > ${input.agora}
                        THEN "escalonamentos_whatsapp"."bloqueadoAte"
                    WHEN (
                        CASE
                            WHEN "escalonamentos_whatsapp"."janelaInicioEm" IS NULL
                                OR "escalonamentos_whatsapp"."janelaInicioEm" <= ${janelaExpiradaAntesDe}
                                THEN 1
                            ELSE "escalonamentos_whatsapp"."janelaContador" + 1
                        END
                    ) > ${input.maxMessages}
                        THEN ${novoBloqueioAte}
                    ELSE NULL
                END,
                "avisoLimiteEnviadoEm" = CASE
                    WHEN NOT ${contabilizarNaJanela}
                        THEN "escalonamentos_whatsapp"."avisoLimiteEnviadoEm"
                    WHEN "escalonamentos_whatsapp"."bloqueadoAte" > ${input.agora}
                        THEN "escalonamentos_whatsapp"."avisoLimiteEnviadoEm"
                    ELSE NULL
                END,
                "atualizadoEm" = ${input.agora}
            WHERE "escalonamentos_whatsapp"."estado" = 'BOT'
            RETURNING "janelaContador", "contadorDiario", "bloqueadoAte"
        `);

        const row = rows[0];
        if (!row) {
            return {
                resultado: 'NAO_APLICAVEL',
                janelaContador: null,
                contadorDiario: null,
                diaLocal: null,
                bloqueadoAte: null,
            };
        }
        if (row.contadorDiario > input.dailyMaxMessages) {
            return {
                resultado: 'TETO_DIARIO',
                janelaContador: row.janelaContador,
                contadorDiario: row.contadorDiario,
                diaLocal: input.diaLocal,
                bloqueadoAte: row.bloqueadoAte,
            };
        }
        if (!row.bloqueadoAte || row.bloqueadoAte <= input.agora) {
            return {
                resultado: 'PERMITIDO',
                janelaContador: row.janelaContador,
                contadorDiario: row.contadorDiario,
                diaLocal: input.diaLocal,
                bloqueadoAte: row.bloqueadoAte,
            };
        }

        const noticeClaim = await prisma.escalonamentoWhatsApp.updateMany({
            where: {
                telefone,
                estado: EstadoEscalonamento.BOT,
                bloqueadoAte: { gt: input.agora },
                contadorDiario: { lte: input.dailyMaxMessages },
                avisoLimiteEnviadoEm: null,
            },
            data: { avisoLimiteEnviadoEm: input.agora },
        });
        return {
            resultado:
                noticeClaim.count === 1
                    ? 'BLOQUEADO_PRIMEIRO_AVISO'
                    : 'BLOQUEADO_SILENCIO',
            janelaContador: row.janelaContador,
            contadorDiario: row.contadorDiario,
            diaLocal: input.diaLocal,
            bloqueadoAte: row.bloqueadoAte,
        };
    }

    async liberarAvisoLimite(
        telefone: string,
        reivindicadoEm: Date,
    ): Promise<void> {
        const prisma = await this.getPrisma();
        await prisma.escalonamentoWhatsApp.updateMany({
            where: {
                telefone,
                estado: EstadoEscalonamento.BOT,
                avisoLimiteEnviadoEm: reivindicadoEm,
            },
            data: { avisoLimiteEnviadoEm: null },
        });
    }
}

export class InMemoryEscalationStateRepository implements EscalationStateRepository {
    private readonly states = new Map<string, EscalationState>();
    private readonly orcamentoMidia = new Map<
        string,
        { inicio: Date; contador: number }
    >();
    private readonly processedMessages = new Set<string>();
    falharProximoTakeover = false;

    async obter(
        telefone: string,
        agora: Date,
    ): Promise<EscalationState | null> {
        const state = this.states.get(telefone);
        if (
            state &&
            state.estado === EstadoEscalonamento.HUMANO_ATIVO &&
            state.expiraEm !== null &&
            state.expiraEm < agora
        ) {
            state.estado = EstadoEscalonamento.BOT;
            state.humanoUltimaMensagemEm = null;
            state.expiraEm = null;
            state.atualizadoEm = agora;
        } else if (
            state &&
            state.estado === EstadoEscalonamento.ESCALADO &&
            state.expiraEm !== null &&
            state.expiraEm < agora
        ) {
            state.estado = EstadoEscalonamento.BOT;
            state.motivo = null;
            state.avisoEsperaEnviadoEm = null;
            state.expiraEm = null;
            state.atualizadoEm = agora;
        }
        return state ? { ...state } : null;
    }

    async registrarRespostaHumana(
        telefone: string,
        mensagemEm: Date,
        agora: Date,
        ttlMs: number,
    ): Promise<EscalationState> {
        const current = this.states.get(telefone);
        const state: EscalationState = {
            telefone,
            estado: EstadoEscalonamento.HUMANO_ATIVO,
            motivo: current?.motivo ?? null,
            escaladoEm: current?.escaladoEm ?? null,
            avisoEsperaEnviadoEm: current?.avisoEsperaEnviadoEm ?? null,
            avisoMidiaEnviadoEm: current?.avisoMidiaEnviadoEm ?? null,
            janelaInicioEm: current?.janelaInicioEm ?? null,
            janelaContador: current?.janelaContador ?? 0,
            bloqueadoAte: current?.bloqueadoAte ?? null,
            avisoLimiteEnviadoEm: current?.avisoLimiteEnviadoEm ?? null,
            diaLocal: current?.diaLocal ?? null,
            contadorDiario: current?.contadorDiario ?? 0,
            humanoUltimaMensagemEm: mensagemEm,
            expiraEm: new Date(agora.getTime() + ttlMs),
            atualizadoEm: agora,
        };
        this.states.set(telefone, state);
        return { ...state };
    }

    async registrarRespostaHumanaIdempotente(
        provedor: string,
        messageId: string,
        telefone: string,
        mensagemEm: Date,
        agora: Date,
        ttlMs: number,
    ): Promise<{ duplicado: boolean; estado: EscalationState | null }> {
        const key = `${provedor}:${messageId}`;
        if (this.processedMessages.has(key)) {
            return { duplicado: true, estado: null };
        }

        this.processedMessages.add(key);
        try {
            if (this.falharProximoTakeover) {
                this.falharProximoTakeover = false;
                throw new Error('falha simulada no takeover');
            }
            const state = await this.registrarRespostaHumana(
                telefone,
                mensagemEm,
                agora,
                ttlMs,
            );
            return { duplicado: false, estado: state };
        } catch (error) {
            this.processedMessages.delete(key);
            throw error;
        }
    }

    async escalar(
        telefone: string,
        motivo: string,
        escaladoEm: Date,
        expiraEm: Date,
    ): Promise<{ estado: EscalationState; novaEscalada: boolean }> {
        const current = this.states.get(telefone);
        if (current?.estado === EstadoEscalonamento.ESCALADO) {
            return { estado: { ...current }, novaEscalada: false };
        }

        const state: EscalationState = {
            telefone,
            estado: EstadoEscalonamento.ESCALADO,
            motivo,
            escaladoEm,
            avisoEsperaEnviadoEm: null,
            avisoMidiaEnviadoEm: current?.avisoMidiaEnviadoEm ?? null,
            janelaInicioEm: current?.janelaInicioEm ?? null,
            janelaContador: current?.janelaContador ?? 0,
            bloqueadoAte: current?.bloqueadoAte ?? null,
            avisoLimiteEnviadoEm: current?.avisoLimiteEnviadoEm ?? null,
            diaLocal: current?.diaLocal ?? null,
            contadorDiario: current?.contadorDiario ?? 0,
            humanoUltimaMensagemEm: null,
            expiraEm,
            atualizadoEm: escaladoEm,
        };
        this.states.set(telefone, state);
        return { estado: { ...state }, novaEscalada: true };
    }

    async reivindicarAviso(
        telefone: string,
        agora: Date,
    ): Promise<{ reivindicado: boolean; reivindicadoEm: Date }> {
        const state = this.states.get(telefone);
        if (
            !state ||
            state.estado !== EstadoEscalonamento.ESCALADO ||
            state.avisoEsperaEnviadoEm !== null
        ) {
            return { reivindicado: false, reivindicadoEm: agora };
        }
        state.avisoEsperaEnviadoEm = agora;
        state.atualizadoEm = agora;
        return { reivindicado: true, reivindicadoEm: agora };
    }

    async liberarAviso(telefone: string, reivindicadoEm: Date): Promise<void> {
        const state = this.states.get(telefone);
        if (
            state?.estado === EstadoEscalonamento.ESCALADO &&
            state.avisoEsperaEnviadoEm?.getTime() === reivindicadoEm.getTime()
        ) {
            state.avisoEsperaEnviadoEm = null;
            state.atualizadoEm = new Date();
        }
    }

    async reivindicarAvisoMidia(
        telefone: string,
        agora: Date,
        cooldownMs: number,
    ): Promise<{ reivindicado: boolean; reivindicadoEm: Date }> {
        // Linha BOT criada por mídia é intencional; leitores não usam existência da linha para escalonar.
        const state = this.states.get(telefone);
        const last = state?.avisoMidiaEnviadoEm;
        if (state && state.estado !== EstadoEscalonamento.BOT) {
            return { reivindicado: false, reivindicadoEm: agora };
        }
        if (last && agora.getTime() - last.getTime() < cooldownMs) {
            return { reivindicado: false, reivindicadoEm: agora };
        }

        const next: EscalationState = state ?? {
            telefone,
            estado: EstadoEscalonamento.BOT,
            motivo: null,
            escaladoEm: null,
            avisoEsperaEnviadoEm: null,
            avisoMidiaEnviadoEm: null,
            janelaInicioEm: null,
            janelaContador: 0,
            bloqueadoAte: null,
            avisoLimiteEnviadoEm: null,
            diaLocal: null,
            contadorDiario: 0,
            humanoUltimaMensagemEm: null,
            expiraEm: null,
            atualizadoEm: agora,
        };
        next.avisoMidiaEnviadoEm = agora;
        next.atualizadoEm = agora;
        this.states.set(telefone, next);
        return { reivindicado: true, reivindicadoEm: agora };
    }

    async liberarAvisoMidia(
        telefone: string,
        reivindicadoEm: Date,
    ): Promise<void> {
        const state = this.states.get(telefone);
        if (
            state?.avisoMidiaEnviadoEm?.getTime() === reivindicadoEm.getTime()
        ) {
            state.avisoMidiaEnviadoEm = null;
            state.atualizadoEm = new Date();
        }
    }

    async consumirOrcamentoClassificacaoMidia(
        telefone: string,
        input: OrcamentoClassificacaoMidiaInput,
    ): Promise<boolean> {
        const state = this.states.get(telefone);
        if (state && state.estado !== EstadoEscalonamento.BOT) {
            return false;
        }
        if (!state) {
            this.states.set(telefone, {
                telefone,
                estado: EstadoEscalonamento.BOT,
                motivo: null,
                escaladoEm: null,
                avisoEsperaEnviadoEm: null,
                avisoMidiaEnviadoEm: null,
                janelaInicioEm: null,
                janelaContador: 0,
                bloqueadoAte: null,
                avisoLimiteEnviadoEm: null,
                diaLocal: null,
                contadorDiario: 0,
                humanoUltimaMensagemEm: null,
                expiraEm: null,
                atualizadoEm: input.agora,
            });
        }

        const atual = this.orcamentoMidia.get(telefone);
        const expirada =
            !atual ||
            atual.inicio.getTime() <= input.agora.getTime() - input.windowMs;
        const proximo = expirada
            ? { inicio: input.agora, contador: 1 }
            : { inicio: atual.inicio, contador: atual.contador + 1 };
        this.orcamentoMidia.set(telefone, proximo);
        return proximo.contador <= input.maxClassificacoes;
    }

    async contabilizarMensagemBot(
        telefone: string,
        input: IncomingMessageRateLimitInput,
    ): Promise<IncomingMessageRateLimitDecision> {
        const contabilizarNaJanela = input.contabilizarNaJanela !== false;
        let state = this.states.get(telefone);
        if (state && state.estado !== EstadoEscalonamento.BOT) {
            return {
                resultado: 'NAO_APLICAVEL',
                janelaContador: null,
                contadorDiario: null,
                diaLocal: null,
                bloqueadoAte: null,
            };
        }

        if (!state) {
            state = {
                telefone,
                estado: EstadoEscalonamento.BOT,
                motivo: null,
                escaladoEm: null,
                avisoEsperaEnviadoEm: null,
                avisoMidiaEnviadoEm: null,
                janelaInicioEm: contabilizarNaJanela ? input.agora : null,
                janelaContador: contabilizarNaJanela ? 1 : 0,
                bloqueadoAte: null,
                avisoLimiteEnviadoEm: null,
                diaLocal: input.diaLocal,
                contadorDiario: 1,
                humanoUltimaMensagemEm: null,
                expiraEm: null,
                atualizadoEm: input.agora,
            };
            this.states.set(telefone, state);
        } else {
            const emSoftblock = Boolean(
                state.bloqueadoAte && state.bloqueadoAte > input.agora,
            );
            if (contabilizarNaJanela) {
                const janelaExpirada =
                    !state.janelaInicioEm ||
                    state.janelaInicioEm.getTime() <=
                        input.agora.getTime() - input.windowMs;
                state.janelaContador = emSoftblock
                    ? state.janelaContador
                    : janelaExpirada
                      ? 1
                      : state.janelaContador + 1;
                state.janelaInicioEm = emSoftblock
                    ? state.janelaInicioEm
                    : janelaExpirada
                      ? input.agora
                      : state.janelaInicioEm;
            }
            state.contadorDiario =
                state.diaLocal === input.diaLocal
                    ? state.contadorDiario + 1
                    : 1;
            state.diaLocal = input.diaLocal;
            state.atualizadoEm = input.agora;

            if (contabilizarNaJanela && !emSoftblock) {
                state.bloqueadoAte =
                    state.janelaContador > input.maxMessages
                        ? new Date(input.agora.getTime() + input.softblockMs)
                        : null;
                state.avisoLimiteEnviadoEm = null;
            }
        }

        if (state.contadorDiario > input.dailyMaxMessages) {
            return {
                resultado: 'TETO_DIARIO',
                janelaContador: state.janelaContador,
                contadorDiario: state.contadorDiario,
                diaLocal: state.diaLocal,
                bloqueadoAte: state.bloqueadoAte,
            };
        }
        if (!state.bloqueadoAte || state.bloqueadoAte <= input.agora) {
            return {
                resultado: 'PERMITIDO',
                janelaContador: state.janelaContador,
                contadorDiario: state.contadorDiario,
                diaLocal: state.diaLocal,
                bloqueadoAte: state.bloqueadoAte,
            };
        }
        if (state.avisoLimiteEnviadoEm === null) {
            state.avisoLimiteEnviadoEm = input.agora;
            return {
                resultado: 'BLOQUEADO_PRIMEIRO_AVISO',
                janelaContador: state.janelaContador,
                contadorDiario: state.contadorDiario,
                diaLocal: state.diaLocal,
                bloqueadoAte: state.bloqueadoAte,
            };
        }
        return {
            resultado: 'BLOQUEADO_SILENCIO',
            janelaContador: state.janelaContador,
            contadorDiario: state.contadorDiario,
            diaLocal: state.diaLocal,
            bloqueadoAte: state.bloqueadoAte,
        };
    }

    async liberarAvisoLimite(
        telefone: string,
        reivindicadoEm: Date,
    ): Promise<void> {
        const state = this.states.get(telefone);
        if (
            state?.estado === EstadoEscalonamento.BOT &&
            state.avisoLimiteEnviadoEm?.getTime() === reivindicadoEm.getTime()
        ) {
            state.avisoLimiteEnviadoEm = null;
            state.atualizadoEm = new Date();
        }
    }
}

let repository: EscalationStateRepository =
    process.env.NODE_ENV === 'test'
        ? new InMemoryEscalationStateRepository()
        : new PrismaEscalationStateRepository();

export function getEscalationStateRepository(): EscalationStateRepository {
    return repository;
}

export function setEscalationStateRepository(
    value: EscalationStateRepository,
): void {
    repository = value;
}
