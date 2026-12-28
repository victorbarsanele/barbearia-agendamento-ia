import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import {
    listarFilaEspera,
    removerDaFilaEspera,
    type EntradaFilaEspera,
    type PeriodoFilaEspera,
} from '../services/filaEspera.service';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { SkeletonCard } from '../components/SkeletonCard';
import { Card } from '../components/ui/Card';
import { IconButton } from '../components/ui/IconButton';
import { PageHeader } from '../components/ui/PageHeader';
import { formatarTelefone } from '../utils/formatarTelefone';

const PERIODOS: Record<PeriodoFilaEspera, string> = {
    MANHA: 'Manhã',
    TARDE: 'Tarde',
    NOITE: 'Noite',
    QUALQUER: 'Qualquer horário',
};

function mensagemDoErro(error: unknown, fallback: string): string {
    return error instanceof Error && error.message ? error.message : fallback;
}

function formatarDia(data: string): string {
    const texto = new Intl.DateTimeFormat('pt-BR', {
        timeZone: 'America/Sao_Paulo',
        weekday: 'long',
        day: '2-digit',
        month: '2-digit',
    }).format(new Date(`${data}T12:00:00-03:00`));
    return texto.charAt(0).toUpperCase() + texto.slice(1);
}

function formatarHora(isoDate: string): string {
    return new Intl.DateTimeFormat('pt-BR', {
        timeZone: 'America/Sao_Paulo',
        hour: '2-digit',
        minute: '2-digit',
    }).format(new Date(isoDate));
}

/** A API já devolve por dia e ordem de entrada. */
function agruparPorDia(
    entradas: EntradaFilaEspera[],
): [string, EntradaFilaEspera[]][] {
    const dias = new Map<string, EntradaFilaEspera[]>();
    for (const entrada of entradas) {
        dias.set(entrada.data, [...(dias.get(entrada.data) ?? []), entrada]);
    }
    return [...dias];
}

export function FilaEsperaPage() {
    const [entradas, setEntradas] = useState<EntradaFilaEspera[]>([]);
    const [loading, setLoading] = useState(true);
    const [erro, setErro] = useState<string | null>(null);
    const [pendente, setPendente] = useState<EntradaFilaEspera | null>(null);
    const [removendo, setRemovendo] = useState(false);

    useEffect(() => {
        let ativo = true;

        void listarFilaEspera()
            .then((resultado) => {
                if (ativo) setEntradas(resultado);
            })
            .catch((error: unknown) => {
                if (ativo) {
                    setErro(
                        mensagemDoErro(
                            error,
                            'Não foi possível carregar a fila de espera.',
                        ),
                    );
                }
            })
            .finally(() => {
                if (ativo) setLoading(false);
            });

        return () => {
            ativo = false;
        };
    }, []);

    const handleRemover = async () => {
        if (!pendente) return;

        setRemovendo(true);
        setErro(null);
        try {
            await removerDaFilaEspera(pendente.id);
            setEntradas((atuais) =>
                atuais.filter((entrada) => entrada.id !== pendente.id),
            );
        } catch (error) {
            setErro(
                mensagemDoErro(
                    error,
                    'Não foi possível remover o cliente da fila.',
                ),
            );
        } finally {
            setRemovendo(false);
            setPendente(null);
        }
    };

    return (
        <main className="mx-auto min-h-screen w-full max-w-[600px] bg-[var(--color-bg)] p-4 pb-20 sm:p-6 sm:pb-24">
            <PageHeader
                variant="form"
                title="Fila de espera"
                subtitle="Clientes que querem vaga em um dia lotado, por ordem de entrada."
                backTo="/"
                backStyle="icon"
            />

            {erro && (
                <div
                    role="alert"
                    className="mb-4 rounded-[8px] border border-[var(--color-danger)]/40 bg-[var(--color-danger-muted)] px-3 py-2 text-sm text-[var(--color-danger-text)]"
                >
                    {erro}
                </div>
            )}

            {loading && (
                <div
                    className="space-y-3"
                    aria-label="Carregando fila de espera"
                >
                    <SkeletonCard count={3} variant="row" />
                </div>
            )}

            {!loading && !erro && entradas.length === 0 && (
                <Card>
                    <p className="text-sm text-[var(--color-text-secondary)]">
                        Ninguém na fila. Os clientes entram pelo WhatsApp quando
                        o dia que querem está lotado.
                    </p>
                </Card>
            )}

            {agruparPorDia(entradas).map(([dia, doDia]) => (
                <section key={dia} className="mb-6">
                    <h2 className="mb-3 text-base font-semibold text-[var(--color-text-primary)]">
                        {formatarDia(dia)}
                    </h2>
                    <div className="space-y-3">
                        {doDia.map((entrada) => (
                            <Card
                                key={entrada.id}
                                data-testid="fila-espera-item"
                                className="flex items-center justify-between gap-3 bg-[var(--color-surface-elevated)]"
                            >
                                <div className="min-w-0 flex-1">
                                    <p className="break-words text-sm font-semibold text-[var(--color-text-primary)]">
                                        {entrada.nomeCliente}
                                    </p>
                                    <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
                                        {entrada.servico},{' '}
                                        {PERIODOS[
                                            entrada.periodo
                                        ].toLocaleLowerCase('pt-BR')}
                                    </p>
                                    <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
                                        {formatarTelefone(entrada.telefone)}
                                    </p>
                                    {entrada.oferta && (
                                        <p className="mt-2 text-sm font-semibold text-[var(--color-gold)]">
                                            Vaga das{' '}
                                            {formatarHora(
                                                entrada.oferta.inicio,
                                            )}{' '}
                                            oferecida, responde até{' '}
                                            {formatarHora(
                                                entrada.oferta.expiraEm,
                                            )}
                                        </p>
                                    )}
                                </div>
                                <IconButton
                                    variant="danger"
                                    ariaLabel={`Remover ${entrada.nomeCliente} da fila`}
                                    disabled={removendo}
                                    onClick={() => setPendente(entrada)}
                                >
                                    <Trash2 className="h-[18px] w-[18px]" />
                                </IconButton>
                            </Card>
                        ))}
                    </div>
                </section>
            ))}

            <ConfirmDialog
                open={pendente !== null}
                title="Remover da fila?"
                description={`${pendente?.nomeCliente ?? 'O cliente'} não será avisado se abrir vaga nesse dia. O cliente não recebe mensagem sobre a remoção.`}
                confirmText="Remover"
                cancelText="Cancelar"
                loadingText="Removendo..."
                loading={removendo}
                onConfirm={() => void handleRemover()}
                onCancel={() => setPendente(null)}
            />
        </main>
    );
}
