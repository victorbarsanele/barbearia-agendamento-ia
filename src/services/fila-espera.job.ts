import {
    isFilaEsperaEnabled,
    validarFilaEsperaConfig,
} from '../config/fila-espera';
import { observarFilaEspera } from '../lib/fila-espera-events';
import { getFilaEsperaRepository } from '../repositories/fila-espera.repository';
import { describeSafeError } from '../whatsapp/audio-error';
import { processarFilaEspera } from './fila-espera.service';

const VARREDURA_MS = 6 * 60 * 60 * 1000;
const NOVA_TENTATIVA_MS = 5 * 60 * 1000;

function logFalha(evento: string, error: unknown): void {
    console.error('[FILA ESPERA] falha', {
        evento,
        erro: describeSafeError(error),
    });
}

/**
 * Dorme até o próximo prazo, para não manter o banco acordado; a varredura de 6 h
 * cobre evento perdido. Com a fila desligada, não observa eventos nem consulta nada.
 */
export function iniciarJobFilaEspera(): () => void {
    if (!isFilaEsperaEnabled()) {
        return () => undefined;
    }
    validarFilaEsperaConfig();

    let timer: NodeJS.Timeout | undefined;
    let parado = false;
    let rodando = false;
    let pendente = false;

    const armar = (proximo: Date | null): void => {
        if (parado) return;
        clearTimeout(timer);
        const espera = proximo
            ? Math.max(0, proximo.getTime() - Date.now())
            : VARREDURA_MS;
        timer = setTimeout(rodar, Math.min(espera, VARREDURA_MS));
        timer.unref();
    };

    const executar = async (): Promise<void> => {
        rodando = true;
        let proximo: Date | null = null;
        try {
            do {
                pendente = false;
                proximo = await processarFilaEspera();
            } while (pendente && !parado);
        } catch (error) {
            logFalha('ciclo', error);
            proximo = new Date(Date.now() + NOVA_TENTATIVA_MS);
        } finally {
            rodando = false;
            armar(proximo);
        }
    };

    function rodar(): void {
        if (parado) return;
        if (rodando) {
            pendente = true;
            return;
        }
        void executar();
    }

    const parar = observarFilaEspera((evento) => {
        if (evento.tipo === 'avaliar') {
            rodar();
            return;
        }
        if (evento.fim.getTime() <= Date.now()) return;
        void getFilaEsperaRepository()
            .registrarVaga(evento.inicio, evento.fim)
            .then(rodar)
            .catch((error: unknown) => logFalha('registrar_vaga', error));
    });

    rodar();
    return () => {
        parado = true;
        clearTimeout(timer);
        parar();
    };
}
