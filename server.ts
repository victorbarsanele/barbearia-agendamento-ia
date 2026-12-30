import { config } from 'dotenv';
import { validarAgendamentoConfig } from './src/config/agendamento';

const globalWithDotenvFlag = globalThis as typeof globalThis & {
    __dotenvConfigLoaded?: boolean;
};

if (!globalWithDotenvFlag.__dotenvConfigLoaded && !process.env.VITEST) {
    config({ override: true });
    globalWithDotenvFlag.__dotenvConfigLoaded = true;
}

import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { AppError } from './src/lib/app-error';
import { agendamentoRoutes } from './src/routes/agendamento.routes';
import { bloqueioRoutes } from './src/routes/bloqueio.routes';
import { authRoutes } from './src/routes/auth.routes';
import { clienteRoutes } from './src/routes/cliente.routes';
import { pacoteRoutes } from './src/routes/pacote.routes';
import { relatorioRoutes } from './src/routes/relatorio.routes';
import { servicoRoutes } from './src/routes/servico.routes';
import { webhookRoutes } from './src/routes/webhook.routes';
import { horarioFuncionamentoRoutes } from './src/routes/horario-funcionamento.routes';
import { configuracaoAgendamentoRoutes } from './src/routes/configuracao-agendamento.routes';
import { filaEsperaRoutes } from './src/routes/fila-espera.routes';
import { numeroIgnoradoWhatsAppRoutes } from './src/routes/numero-ignorado-whatsapp.routes';
import { registerAuthPlugin } from './src/plugins/auth.plugin';
import { validateWhatsAppConfiguration } from './src/whatsapp/config';
import {
    iniciarJobLembretesRascunho,
    validarJobLembretesRascunhoConfig,
} from './src/services/pending-agendamento-reminder.service';
import {
    getAutoConclusaoConfig,
    validarAutoConclusaoConfig,
} from './src/config/auto-conclusao';
import { validarFilaEsperaConfig } from './src/config/fila-espera';
import { iniciarJobFilaEspera } from './src/services/fila-espera.job';
import { validarLembreteDiarioConfig } from './src/config/lembrete-diario';
import { iniciarJobLembreteDiario } from './src/services/lembrete-diario.job';
import { iniciarJobAutoConclusao } from './src/services/auto-conclusao-agendamento.service';
import { getGoogleCalendarConfig } from './src/google-calendar/config';
import { GoogleCalendarAdapter } from './src/google-calendar/google-calendar.adapter';
import { iniciarReconciliacaoGoogleAgenda } from './src/google-calendar/sync.scheduler';
import {
    iniciarWorkerGoogleAgenda,
    validarGoogleCalendarWorkerConfig,
} from './src/google-calendar/sync.worker';

const app = Fastify({
    logger: true,
});
let stopPendingBookingReminder: (() => void) | undefined;
let stopAutoConclusao: (() => void) | undefined;
let stopFilaEspera: (() => void) | undefined;
let stopLembreteDiario: (() => void) | undefined;
let stopGoogleCalendarWorker: (() => Promise<void>) | undefined;
let stopGoogleCalendarReconciliation: (() => Promise<void>) | undefined;

app.addHook('onClose', async () => {
    stopPendingBookingReminder?.();
    stopAutoConclusao?.();
    stopFilaEspera?.();
    stopLembreteDiario?.();
    await Promise.all([
        stopGoogleCalendarWorker?.(),
        stopGoogleCalendarReconciliation?.(),
    ]);
});

const allowedOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
        void reply
            .status(error.statusCode)
            .send({ message: error.message, ...(error.details ?? {}) });
        return;
    }

    if (
        typeof error === 'object' &&
        error !== null &&
        'validation' in error &&
        Array.isArray((error as { validation?: unknown[] }).validation)
    ) {
        const validationErrors =
            (error as { validation?: Array<{ message?: string }> })
                .validation ?? [];
        const message = validationErrors
            .map((validationError) => validationError.message)
            .filter((message): message is string => Boolean(message))
            .join(', ');

        void reply.status(400).send({
            message: message
                ? `Requisição inválida: ${message}`
                : 'Requisição inválida.',
        });
        return;
    }

    app.log.error(error);
    void reply.status(500).send({ message: 'Erro interno do servidor.' });
});

void app.register(cookie);
void app.register(cors, {
    origin: allowedOrigins,
    credentials: true,
});
void app.register(rateLimit, {
    max: 100,
    timeWindow: '1 minute',
});
void app.register(helmet);
void app.register(registerAuthPlugin);
void app.register(authRoutes);
void app.register(clienteRoutes);
void app.register(servicoRoutes);
void app.register(pacoteRoutes);
void app.register(relatorioRoutes);
void app.register(agendamentoRoutes);
void app.register(bloqueioRoutes);
void app.register(horarioFuncionamentoRoutes);
void app.register(configuracaoAgendamentoRoutes);
void app.register(numeroIgnoradoWhatsAppRoutes);
void app.register(filaEsperaRoutes);
void app.register(webhookRoutes);

app.get('/health', async () => {
    return { status: 'ok' };
});

const port = Number(process.env.PORT ?? 3333);

const start = async (): Promise<void> => {
    try {
        validarAgendamentoConfig();
        validarAutoConclusaoConfig();
        validarJobLembretesRascunhoConfig();
        validarGoogleCalendarWorkerConfig();
        validarFilaEsperaConfig();
        validarLembreteDiarioConfig();
        validateWhatsAppConfiguration();
        await app.listen({ port, host: '0.0.0.0' });
        app.log.info({ nodeVersion: process.version }, 'node.runtime');
        stopPendingBookingReminder = iniciarJobLembretesRascunho();
        stopFilaEspera = iniciarJobFilaEspera();
        stopLembreteDiario = iniciarJobLembreteDiario();
        if (getAutoConclusaoConfig().enabled) {
            stopAutoConclusao = iniciarJobAutoConclusao();
        }

        const googleCalendarConfig = getGoogleCalendarConfig((message) =>
            app.log.error(message),
        );
        if (googleCalendarConfig.enabled) {
            try {
                const adapter = new GoogleCalendarAdapter(googleCalendarConfig);
                stopGoogleCalendarWorker = iniciarWorkerGoogleAgenda(adapter);
                stopGoogleCalendarReconciliation =
                    iniciarReconciliacaoGoogleAgenda(adapter);
            } catch {
                app.log.error(
                    'Sincronização Google Agenda desabilitada: falha ao inicializar integração.',
                );
            }
        }

        const shutdown = (): void => {
            void app.close().catch((error: unknown) => app.log.error(error));
        };
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
    } catch (error) {
        app.log.error(error);
        process.exit(1);
    }
};

void start();
