import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EstadoEscalonamento, PrismaClient } from '@prisma/client';
import prisma from '../lib/prisma';
import { PrismaEscalationStateRepository } from './escalation-state.repository';

const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PHONE = `551199${RUN_ID.replace(/\D/g, '').slice(-7)}`;
const MESSAGE_IDS = [
    `concurrent-echo-${RUN_ID}`,
    `failed-transaction-${RUN_ID}`,
];

describe('PrismaEscalationStateRepository claim integration', () => {
    function rateLimitInput(
        agora = new Date(),
        overrides: Partial<{
            diaLocal: string;
            windowMs: number;
            maxMessages: number;
            softblockMs: number;
            dailyMaxMessages: number;
            contabilizarNaJanela: boolean;
        }> = {},
    ) {
        return {
            agora,
            diaLocal: '2026-11-29',
            windowMs: 60_000,
            maxMessages: 2,
            softblockMs: 300_000,
            dailyMaxMessages: 100,
            ...overrides,
        };
    }

    async function cleanup(): Promise<void> {
        await prisma.escalonamentoWhatsApp.deleteMany({
            where: { telefone: PHONE },
        });
        await prisma.mensagemWhatsAppProcessada.deleteMany({
            where: {
                provedor: 'ycloud',
                idMensagem: { in: MESSAGE_IDS },
            },
        });
    }

    beforeEach(cleanup);
    afterEach(cleanup);

    it('allows exactly one softblock notice claim under concurrent messages', async () => {
        const repository = new PrismaEscalationStateRepository(prisma);
        const now = new Date();
        const results = await Promise.all(
            Array.from({ length: 10 }, () =>
                repository.contabilizarMensagemBot(PHONE, rateLimitInput(now)),
            ),
        );

        expect(
            results.filter(
                (result) => result.resultado === 'BLOQUEADO_PRIMEIRO_AVISO',
            ),
        ).toHaveLength(1);
        expect(
            results.filter(
                (result) => result.resultado === 'BLOQUEADO_SILENCIO',
            ),
        ).toHaveLength(7);

        const state = await prisma.escalonamentoWhatsApp.findUnique({
            where: { telefone: PHONE },
        });
        expect(state).toMatchObject({
            janelaContador: 3,
            contadorDiario: 10,
            estado: EstadoEscalonamento.BOT,
        });
        expect(state?.bloqueadoAte).not.toBeNull();
        expect(state?.avisoLimiteEnviadoEm).not.toBeNull();
    });

    it('persists rate-limit counters across repository recreation', async () => {
        const now = new Date();
        const firstRepository = new PrismaEscalationStateRepository(prisma);
        const secondRepository = new PrismaEscalationStateRepository(prisma);

        await firstRepository.contabilizarMensagemBot(
            PHONE,
            rateLimitInput(now, { maxMessages: 5 }),
        );
        const second = await secondRepository.contabilizarMensagemBot(
            PHONE,
            rateLimitInput(new Date(now.getTime() + 1), { maxMessages: 5 }),
        );

        expect(second).toMatchObject({
            resultado: 'PERMITIDO',
            janelaContador: 2,
            contadorDiario: 2,
        });
    });

    it('counts concurrent interactive replies daily without consuming the window', async () => {
        const repository = new PrismaEscalationStateRepository(prisma);
        const now = new Date();
        const clicks = await Promise.all(
            Array.from({ length: 12 }, () =>
                repository.contabilizarMensagemBot(
                    PHONE,
                    rateLimitInput(now, {
                        contabilizarNaJanela: false,
                        maxMessages: 1,
                    }),
                ),
            ),
        );

        expect(clicks.every((result) => result.resultado === 'PERMITIDO')).toBe(
            true,
        );
        expect(clicks.every((result) => result.janelaContador === 0)).toBe(
            true,
        );
        const stateAfterClicks = await prisma.escalonamentoWhatsApp.findUnique({
            where: { telefone: PHONE },
        });
        expect(stateAfterClicks).toMatchObject({
            janelaInicioEm: null,
            janelaContador: 0,
            contadorDiario: 12,
            bloqueadoAte: null,
        });

        const text = await repository.contabilizarMensagemBot(
            PHONE,
            rateLimitInput(new Date(now.getTime() + 1), { maxMessages: 1 }),
        );
        expect(text).toMatchObject({
            resultado: 'PERMITIDO',
            janelaContador: 1,
            contadorDiario: 13,
        });
    });

    it('enforces the daily ceiling and resets it for the next local day', async () => {
        const repository = new PrismaEscalationStateRepository(prisma);
        const firstDay = new Date('2026-11-29T02:59:00.000Z');
        const nextLocalDay = new Date('2026-11-29T03:01:00.000Z');

        expect(
            (
                await repository.contabilizarMensagemBot(
                    PHONE,
                    rateLimitInput(firstDay, {
                        diaLocal: '2026-11-28',
                        maxMessages: 10,
                        dailyMaxMessages: 1,
                    }),
                )
            ).resultado,
        ).toBe('PERMITIDO');
        expect(
            (
                await repository.contabilizarMensagemBot(
                    PHONE,
                    rateLimitInput(nextLocalDay, {
                        diaLocal: '2026-11-29',
                        maxMessages: 10,
                        dailyMaxMessages: 1,
                    }),
                )
            ).resultado,
        ).toBe('PERMITIDO');
        expect(
            (
                await repository.contabilizarMensagemBot(
                    PHONE,
                    rateLimitInput(new Date(nextLocalDay.getTime() + 1000), {
                        diaLocal: '2026-11-29',
                        maxMessages: 10,
                        dailyMaxMessages: 1,
                    }),
                )
            ).resultado,
        ).toBe('TETO_DIARIO');
    });

    it('allows only one concurrent wait-message claim', async () => {
        const repository = new PrismaEscalationStateRepository(prisma);
        const now = new Date();
        await repository.escalar(
            PHONE,
            'palavra_chave',
            now,
            new Date(now.getTime() + 15 * 60 * 1000),
        );

        const claims = await Promise.all(
            Array.from({ length: 10 }, () =>
                repository.reivindicarAviso(PHONE, new Date()),
            ),
        );

        expect(claims.filter((claim) => claim.reivindicado)).toHaveLength(1);
        expect(
            (
                await prisma.escalonamentoWhatsApp.findUnique({
                    where: { telefone: PHONE },
                })
            )?.estado,
        ).toBe(EstadoEscalonamento.ESCALADO);
    });

    it('allows one concurrent media notice claim in BOT during cooldown', async () => {
        const repository = new PrismaEscalationStateRepository(prisma);
        const now = new Date();
        const claims = await Promise.all(
            Array.from({ length: 10 }, () =>
                repository.reivindicarAvisoMidia(PHONE, now, 10 * 60 * 1000),
            ),
        );

        expect(claims.filter((claim) => claim.reivindicado)).toHaveLength(1);
        expect(
            (
                await prisma.escalonamentoWhatsApp.findUnique({
                    where: { telefone: PHONE },
                })
            )?.estado,
        ).toBe(EstadoEscalonamento.BOT);
    });

    it('preserves media cooldown across escalation and expiration', async () => {
        const repository = new PrismaEscalationStateRepository(prisma);
        const now = new Date();
        const firstClaim = await repository.reivindicarAvisoMidia(
            PHONE,
            now,
            10 * 60 * 1000,
        );

        await repository.escalar(
            PHONE,
            'palavra_chave',
            now,
            new Date(now.getTime() + 1000),
        );
        await repository.obter(PHONE, new Date(now.getTime() + 1001));

        const afterExpiration = await repository.reivindicarAvisoMidia(
            PHONE,
            new Date(now.getTime() + 1001),
            10 * 60 * 1000,
        );

        expect(firstClaim.reivindicado).toBe(true);
        expect(afterExpiration.reivindicado).toBe(false);
    });

    it('handles two concurrent human takeover upserts atomically', async () => {
        const repository = new PrismaEscalationStateRepository(prisma);
        const now = new Date();
        const messageId = MESSAGE_IDS[0]!;

        await Promise.all([
            repository.registrarRespostaHumanaIdempotente(
                'ycloud',
                messageId,
                PHONE,
                now,
                now,
                2 * 60 * 60 * 1000,
            ),
            repository.registrarRespostaHumanaIdempotente(
                'ycloud',
                messageId,
                PHONE,
                new Date(now.getTime() + 1000),
                new Date(now.getTime() + 1000),
                2 * 60 * 60 * 1000,
            ),
        ]);

        const marker = await prisma.mensagemWhatsAppProcessada.findMany({
            where: {
                provedor: 'ycloud',
                idMensagem: messageId,
            },
        });
        const rows = await prisma.escalonamentoWhatsApp.findMany({
            where: { telefone: PHONE },
        });
        expect(marker).toHaveLength(1);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.estado).toBe(EstadoEscalonamento.HUMANO_ATIVO);
    });

    it('rolls back marker when transaction fails during takeover upsert', async () => {
        const now = new Date();
        const messageId = MESSAGE_IDS[1]!;
        const failingClient = criarClientComFalhaNoUpsert(prisma);
        const repository = new PrismaEscalationStateRepository(failingClient);

        await expect(
            repository.registrarRespostaHumanaIdempotente(
                'ycloud',
                messageId,
                PHONE,
                now,
                now,
                Number.NaN,
            ),
        ).rejects.toThrow();

        const marker = await prisma.mensagemWhatsAppProcessada.findMany({
            where: {
                provedor: 'ycloud',
                idMensagem: messageId,
            },
        });
        expect(marker).toHaveLength(0);
        expect(
            await prisma.escalonamentoWhatsApp.findUnique({
                where: { telefone: PHONE },
            }),
        ).toBeNull();

        const retry = new PrismaEscalationStateRepository(prisma);
        await expect(
            retry.registrarRespostaHumanaIdempotente(
                'ycloud',
                messageId,
                PHONE,
                now,
                now,
                2 * 60 * 60 * 1000,
            ),
        ).resolves.toMatchObject({ duplicado: false });
    });

    it('budget de classificação de mídia: concorrente respeita o limite, nega não-BOT e zera na janela', async () => {
        const repository = new PrismaEscalationStateRepository(prisma);
        const now = new Date();
        const input = { agora: now, windowMs: 60_000, maxClassificacoes: 3 };

        const results = await Promise.all(
            Array.from({ length: 8 }, () =>
                repository.consumirOrcamentoClassificacaoMidia(PHONE, input),
            ),
        );
        expect(results.filter(Boolean)).toHaveLength(3);

        expect(
            await repository.consumirOrcamentoClassificacaoMidia(PHONE, {
                ...input,
                agora: new Date(now.getTime() + 60_001),
            }),
        ).toBe(true);

        await prisma.escalonamentoWhatsApp.update({
            where: { telefone: PHONE },
            data: { estado: EstadoEscalonamento.HUMANO_ATIVO },
        });
        expect(
            await repository.consumirOrcamentoClassificacaoMidia(PHONE, {
                ...input,
                agora: new Date(now.getTime() + 120_000),
            }),
        ).toBe(false);
    });
});

function criarClientComFalhaNoUpsert(client: PrismaClient): PrismaClient {
    return new Proxy(client, {
        get(target, property, receiver) {
            if (property !== '$transaction') {
                return Reflect.get(target, property, receiver);
            }

            return (
                callback: (transactionClient: unknown) => Promise<unknown>,
            ) =>
                target.$transaction(async (transactionClient) => {
                    const failingTransaction = new Proxy(transactionClient, {
                        get(
                            transactionTarget,
                            transactionProperty,
                            transactionReceiver,
                        ) {
                            if (
                                transactionProperty !== 'escalonamentoWhatsApp'
                            ) {
                                return Reflect.get(
                                    transactionTarget,
                                    transactionProperty,
                                    transactionReceiver,
                                );
                            }

                            const model = Reflect.get(
                                transactionTarget,
                                transactionProperty,
                                transactionReceiver,
                            ) as object;
                            return new Proxy(model, {
                                get(modelTarget, modelProperty, modelReceiver) {
                                    if (modelProperty !== 'upsert') {
                                        return Reflect.get(
                                            modelTarget,
                                            modelProperty,
                                            modelReceiver,
                                        );
                                    }
                                    return () => {
                                        throw new Error('FALHA_FORCADA_TESTE');
                                    };
                                },
                            });
                        },
                    });
                    return callback(failingTransaction);
                });
        },
    });
}
