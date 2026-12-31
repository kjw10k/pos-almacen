"use client";

import { AlertTriangle, RefreshCw, RotateCcw, X } from "lucide-react";
import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";

interface LazyModalErrorBoundaryProps {
  children: ReactNode;
  modalName: string;
  onDismiss?: () => void;
  resetKey?: string | number | boolean;
}

interface LazyModalErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  retryNonce: number;
}

function isChunkLoadError(error: Error | null): boolean {
  if (!error) return false;
  if (error.name === "ChunkLoadError") return true;
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(
    error.message
  );
}

/**
 * Error Boundary reutilizable para modales cargados vía `next/dynamic`.
 * Captura fallos de red o *version skew* (`ChunkLoadError`) sin desmontar
 * la pantalla principal (`/caja` o `/inventario`) ni perder el carrito en memoria.
 */
export class LazyModalErrorBoundary extends Component<
  LazyModalErrorBoundaryProps,
  LazyModalErrorBoundaryState
> {
  public override state: LazyModalErrorBoundaryState = {
    hasError: false,
    error: null,
    retryNonce: 0,
  };

  public static getDerivedStateFromError(
    error: Error
  ): Partial<LazyModalErrorBoundaryState> {
    return {
      hasError: true,
      error,
    };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(
      `[LazyModalErrorBoundary:${this.props.modalName}] Error al cargar modal dinámico:`,
      error,
      info.componentStack
    );
  }

  public override componentDidUpdate(
    prevProps: LazyModalErrorBoundaryProps
  ): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  private handleRetry = (): void => {
    this.setState((prev) => ({
      hasError: false,
      error: null,
      retryNonce: prev.retryNonce + 1,
    }));
  };

  private handleDismiss = (): void => {
    this.setState({ hasError: false, error: null });
    this.props.onDismiss?.();
  };

  private handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  public override render(): ReactNode {
    if (!this.state.hasError) {
      return (
        <Fragment key={this.state.retryNonce}>{this.props.children}</Fragment>
      );
    }

    const chunkFailure = isChunkLoadError(this.state.error);

    return (
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="lazy-modal-error-title"
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-[1px]"
      >
        <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
            <div className="flex items-center gap-2.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-400 text-slate-950">
                <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h2
                  id="lazy-modal-error-title"
                  className="text-base font-black leading-tight"
                >
                  No se pudo abrir {this.props.modalName}
                </h2>
                <p className="text-xs font-semibold text-slate-300">
                  {chunkFailure
                    ? "Error al descargar módulo (actualización o red)"
                    : "Ocurrió un error inesperado en el módulo"}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={this.handleDismiss}
              className="cursor-pointer rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
              aria-label="Cerrar aviso"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-4 p-5">
            <p className="text-sm font-medium text-slate-700">
              {chunkFailure
                ? `Hubo un corte temporal de conexión o una actualización reciente de la aplicación al abrir ${this.props.modalName}.`
                : `No fue posible mostrar ${this.props.modalName} en este momento.`}
            </p>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-900">
              Tu carrito y tu trabajo actual siguen intactos. Puedes reintentar,
              recargar la aplicación o cerrar este aviso para continuar.
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={this.handleRetry}
                className="flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 text-sm font-black text-white hover:bg-slate-800"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Reintentar
              </button>
              <button
                type="button"
                onClick={this.handleReload}
                className="flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-slate-300 bg-white px-4 text-sm font-extrabold text-slate-800 hover:bg-slate-50"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                Recargar página
              </button>
            </div>

            <button
              type="button"
              onClick={this.handleDismiss}
              className="flex h-11 w-full cursor-pointer items-center justify-center rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            >
              Cerrar y volver
            </button>
          </div>
        </div>
      </div>
    );
  }
}
