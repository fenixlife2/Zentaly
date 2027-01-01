import { useEffect, useState } from 'react';
import { KeyRound, Lock, ShieldCheck, User } from 'lucide-react';
import { posApi } from '../services/api.ts';
import type { UserAccount } from '../types.ts';

interface LoginScreenProps {
  onLoginSuccess: (user: Omit<UserAccount, 'pin'>) => void;
}

function FirstAdminSetup({ onLoginSuccess }: LoginScreenProps) {
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    if (pin !== confirmPin) {
      setError('Los PIN no coinciden.');
      return;
    }
    setLoading(true);
    try {
      const result = await posApi.setupInitialAdmin(name, username, pin);
      onLoginSuccess(result.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear el administrador.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0F172A] flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-white rounded-xl shadow-2xl p-7">
        <div className="mb-6">
          <div className="text-xs font-bold tracking-[0.2em] text-[#EA580C] mb-2">CONFIGURACIÓN INICIAL</div>
          <h1 className="text-2xl font-bold text-slate-900">Crear administrador principal</h1>
          <p className="text-sm text-slate-500 mt-2">
            Esta instalación está vacía. Crea las credenciales del administrador que tendrá el control inicial de ZENTALY.
          </p>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="first-admin-name" className="block text-xs font-semibold text-slate-700 mb-1.5">Nombre completo</label>
            <input id="first-admin-name" value={name} onChange={(event) => setName(event.target.value)} required minLength={2} maxLength={100} autoComplete="name" className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#EA580C]/30" placeholder="Nombre del administrador" />
          </div>
          <div>
            <label htmlFor="first-admin-username" className="block text-xs font-semibold text-slate-700 mb-1.5">Usuario</label>
            <input id="first-admin-username" value={username} onChange={(event) => setUsername(event.target.value.toLowerCase())} required minLength={3} maxLength={40} pattern="[a-z0-9._-]+" autoComplete="username" className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#EA580C]/30" placeholder="Ej.: administrador" />
          </div>
          <div>
            <label htmlFor="first-admin-pin" className="block text-xs font-semibold text-slate-700 mb-1.5">PIN / clave de acceso</label>
            <input id="first-admin-pin" type="password" value={pin} onChange={(event) => setPin(event.target.value)} required minLength={6} maxLength={64} autoComplete="new-password" className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#EA580C]/30" placeholder="Mínimo 6 caracteres" />
          </div>
          <div>
            <label htmlFor="first-admin-confirm" className="block text-xs font-semibold text-slate-700 mb-1.5">Confirmar PIN / clave</label>
            <input id="first-admin-confirm" type="password" value={confirmPin} onChange={(event) => setConfirmPin(event.target.value)} required minLength={6} maxLength={64} autoComplete="new-password" className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#EA580C]/30" placeholder="Repita la clave" />
          </div>
          {error && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 font-medium">{error}</div>}
          <button type="submit" disabled={loading} className="w-full py-3 px-4 bg-[#1E293B] hover:bg-slate-800 text-white text-sm font-semibold rounded-lg disabled:opacity-60">
            {loading ? 'Creando administrador...' : 'Crear administrador y entrar'}
          </button>
        </form>
        <p className="text-[11px] text-slate-400 mt-4">Por seguridad, esta creación inicial solo se acepta desde el equipo servidor.</p>
      </div>
    </div>
  );
}

export function LoginScreen({ onLoginSuccess }: LoginScreenProps) {
  const [users, setUsers] = useState<Omit<UserAccount, 'pin'>[]>([]);
  const [companyName, setCompanyName] = useState('ZENTALY POS');
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [usersLoaded, setUsersLoaded] = useState(false);
  const [setupAllowed, setSetupAllowed] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);

  useEffect(() => {
    posApi
      .getPublicUsers()
      .then((res) => {
        setUsers(res.users);
        setCompanyName(res.companyName || 'ZENTALY POS');
        setSetupAllowed(res.setupAllowed);
        setSetupRequired(res.setupRequired);
        setUsersLoaded(true);
      })
      .catch((err) => {
        setUsers([]);
        setError(err instanceof Error ? err.message : 'No se pudo conectar con el servidor ZENTALY.');
        setUsersLoaded(true);
      });
  }, []);

  const performLogin = async (targetUsername: string, targetPin: string) => {
    setError('');
    setLoading(true);
    try {
      const res = await posApi.login(targetUsername, targetPin);
      onLoginSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error de autenticación');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await performLogin(username, pin);
  };

  // Never allow a LAN client to claim an unconfigured server installation.
  if (!usersLoaded) {
    return <div className="min-h-screen bg-[#0F172A] flex items-center justify-center text-sm text-slate-200">Conectando con la base de datos SQLite...</div>;
  }
  if (setupRequired && !error && setupAllowed) {
    return <FirstAdminSetup onLoginSuccess={onLoginSuccess} />;
  }
  if (setupRequired && !error && !setupAllowed) {
    return (
      <div className="min-h-screen bg-[#0F172A] flex items-center justify-center p-4">
        <div className="w-full max-w-lg bg-white rounded-xl shadow-2xl p-7 text-center">
          <h1 className="text-xl font-bold text-slate-900">ZENTALY requiere configuración inicial</h1>
          <p className="text-sm text-slate-500 mt-3">Todavía no existe un administrador. La primera cuenta debe crearse directamente desde el equipo que funciona como servidor.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0F172A] flex items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 bg-white rounded-xl overflow-hidden border border-slate-700 shadow-2xl">
        {/* Left Brand & Role Overview */}
        <div className="lg:col-span-5 bg-black text-white p-7 flex flex-col justify-between border-r border-amber-500/20">
          <div>
            <div className="mb-5 rounded-lg overflow-hidden bg-black border border-amber-500/25 p-2">
              <img
                src="/assets/aistudio/file_000000005d64822fa8b69e7a9ffe0031_8ae44ccd.png"
                alt="ZENTALY POS — Punto de Venta Configurable"
                className="w-full h-auto object-contain block"
              />
            </div>

            <div className="mb-3 text-[11px] text-amber-400/90 font-semibold truncate">
              {companyName}
            </div>

            <h2 className="text-base font-semibold text-white mb-2 text-balance">
              Sistema Comercial, Inventario Dual y Módulo Fiscal SENIAT
            </h2>
            <p className="text-xs text-slate-300 leading-relaxed mb-5">
              Aplicación de escritorio multiusuario con base de datos <strong className="text-amber-300">SQLite Local</strong> y separación estricta entre Panel Administrativo y Caja.
            </p>

            <div className="space-y-2.5 border-t border-slate-800 pt-4 text-xs text-slate-300">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>Panel Administrativo: Ventas por caja y período, Inventario Fiscal/No Fiscal, Kardex, Compras, Libros SENIAT, Art. 177, Reportes X/Z, BCV y Rubros Dinámicos.</span>
              </div>
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>Panel de Cajero: Terminal de Caja Rápida, Clientes, Arqueo/Cierre de su turno y facturación offline sin acceso a administración.</span>
              </div>
            </div>
          </div>

    </div>

        {/* Right Login Form */}
        <div className="lg:col-span-7 p-8 flex flex-col justify-center bg-white">
          <div className="mb-6">
            <h3 className="text-xl font-bold text-slate-900">Iniciar Sesión de Terminal</h3>
            <p className="text-sm text-slate-500 mt-1">
              Seleccione un usuario activo o ingrese su usuario y PIN de acceso.
            </p>
          </div>

          {/* Quick User Directory */}
          <div className="mb-6">
            <label className="block text-xs font-semibold text-slate-600 mb-2">
              Usuarios Registrados en SQLite Local
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {users.map((u) => {
                const selected = username === u.username;
                return (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => {
                      setUsername(u.username);
                      setPin('');
                      setError('');
                    }}
                    className={`text-left p-3 rounded-lg border transition-colors ${
                      selected
                        ? 'border-[#EA580C] bg-orange-50/70'
                        : 'border-slate-200 hover:border-slate-300 bg-slate-50/60'
                    }`}
                  >
                    <div className="text-xs font-semibold text-slate-900 truncate">{u.name}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5">
                      <span className={u.role === 'admin' ? 'text-[#EA580C] font-semibold' : ''}>
                        {u.role === 'admin' ? 'Admin' : 'Cajero'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">{u.username}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="login-username" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Nombre de Usuario
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="login-username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  placeholder="Ej: admin o cmendoza"
                  className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#EA580C]/30 focus:border-[#EA580C]"
                />
              </div>
            </div>

            <div>
              <label htmlFor="login-pin" className="block text-xs font-semibold text-slate-700 mb-1.5">
                PIN de Acceso
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="login-pin"
                  type="password"
                  inputMode="numeric"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  required
                  placeholder="Ingrese su PIN de acceso"
                  className="w-full pl-9 pr-3 py-2.5 text-sm font-mono-num border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#EA580C]/30 focus:border-[#EA580C]"
                />
              </div>
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 px-4 bg-[#1E293B] hover:bg-slate-800 text-white text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <Lock className="w-4 h-4" />
              <span>{loading ? 'Validando acceso...' : 'Entrar con Usuario y PIN'}</span>
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
