import { useState } from 'react';
import { Download, MonitorDown, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, install } = usePWAInstall();
  const [showDesktopGuide, setShowDesktopGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="px-2.5 py-1.5 bg-amber-500 hover:bg-amber-400 text-black text-xs font-bold rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
        title="Instalar ZENTALY POS en el escritorio"
      >
        <Download className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">Instalar Escritorio</span>
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowDesktopGuide(true)}
        className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-600 text-amber-300 text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
        title="Instrucciones e íconos para instalar ZENTALY POS en el escritorio"
      >
        <MonitorDown className="w-3.5 h-3.5" />
        <span className="hidden lg:inline">App Escritorio</span>
      </button>

      {showDesktopGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-xl bg-white border border-slate-300 shadow-2xl overflow-hidden text-slate-900">
            <div className="bg-black px-5 py-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src="/brand/zentaly-pos-mark.png"
                  alt="ZENTALY POS"
                  className="w-10 h-10 rounded-lg object-contain bg-black shrink-0"
                />
                <div>
                  <h3 className="text-sm font-bold text-white">Instalar ZENTALY POS</h3>
                  <p className="text-[11px] text-amber-300">Exclusivo de Escritorio · DB SQLite Local</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowDesktopGuide(false)}
                className="p-1 text-slate-400 hover:text-white rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-700">
              <p className="leading-relaxed">
                Para fijar <strong>ZENTALY POS</strong> como aplicación de escritorio con su ícono oficial y ventana dedicada sin barra de navegador:
              </p>
              <ol className="list-decimal pl-5 space-y-1.5">
                <li>En <strong>Google Chrome</strong> o <strong>Microsoft Edge</strong>, abra el menú superior derecho o el ícono de instalar en la barra de direcciones.</li>
                <li>Seleccione <strong>&quot;Instalar ZENTALY POS&quot;</strong> / <strong>&quot;Crear acceso directo en el escritorio&quot;</strong>.</li>
                <li>También se incluyeron los íconos nativos <code>.ico</code> y <code>.png</code> junto con la configuración de instalador <code>desktop/main.cjs</code> y <code>electron-builder.json</code> para empaquetado <code>.exe</code> / <code>.dmg</code> / <code>.AppImage</code>.</li>
              </ol>
              <div className="pt-2 flex flex-wrap gap-2">
                <a
                  href="/icons/zentaly-pos.ico"
                  download="zentaly-pos.ico"
                  className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-md font-semibold inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Descargar ícono Windows (.ico)</span>
                </a>
                <a
                  href="/icons/icon-512x512.png"
                  download="zentaly-pos-512x512.png"
                  className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-800 rounded-md font-semibold inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Descargar PNG 512px</span>
                </a>
              </div>
              <button
                type="button"
                onClick={() => setShowDesktopGuide(false)}
                className="w-full mt-2 py-2 bg-[#EA580C] hover:bg-[#C2410C] text-white font-bold rounded-lg"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
