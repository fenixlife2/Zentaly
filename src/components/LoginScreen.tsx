import { useEffect, useState } from 'react';
import { KeyRound, Lock, ShieldCheck, Store, User, UserCog } from 'lucide-react';
import { posApi } from '../services/api.ts';
import type { UserAccount } from '../types.ts';

interface LoginScreenProps {
  onLoginSuccess: (user: Omit<UserAccount, 'pin'>) => void;
}

export function LoginScreen({ onLoginSuccess }: LoginScreenProps) {
  const [users, setUsers] = useState<Omit<UserAccount, 'pin'>[]>([]);
  const [companyName, setCompanyName] = useState('ZENTALY POS');
  const [username, setUsername] = useState('admin');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    posApi
      .getPublicUsers()
      .then((res) => {
        setUsers(res.users);
        setCompanyName(res.companyName || 'ZENTALY POS');
      })
      .catch(() => {
        setUsers([
          { id: 'usr-admin-1', name: 'Alejandro Bolívar', username: 'admin', role: 'admin', assignedRegisterId: 'caja-01', active: true, createdAt: '' },
          { id: 'usr-cashier-3', name: 'Carlos Mendoza', username: 'cmendoza', role: 'cashier', assignedRegisterId: 'caja-03', active: true, createdAt: '' },
          { id: 'usr-cashier-1', name: 'María Rodríguez', username: 'mrodriguez', role: 'cashier', assignedRegisterId: 'caja-01', active: true, createdAt: '' },
        ]);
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

  return (
    <div className="min-h-screen bg-[#0F172A] flex items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 bg-white rounded-xl overflow-hidden border border-slate-700 shadow-2xl">
        {/* Left Brand & Role Overview */}
        <div className="lg:col-span-5 bg-black text-white p-7 flex flex-col justify-between border-r border-amber-500/20">
          <div>
            <div className="mb-5 rounded-lg overflow-hidden bg-black border border-amber-500/25 p-2">
              <img
                src="/brand/zentaly-pos-logo.png"
                alt="ZENTALY POS — Punto de Venta Configurable"
                className="w-full h-auto object-contain block"
              />
            </div>

            <div className="mb-3 flex items-center justify-between gap-2 text-[11px]">
              <span className="font-bold tracking-wide text-amber-400">ZENTALY POS</span>
              <span className="text-slate-400 truncate max-w-[180px]">{companyName}</span>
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

          <div className="mt-6 pt-4 border-t border-slate-800 space-y-2">
            <div className="text-[11px] font-semibold text-slate-300">Acceso Directo de Demostración</div>
            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                disabled={loading}
                onClick={() => performLogin('admin', '0000')}
                className="w-full py-2 px-3 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold rounded-lg transition-colors flex items-center justify-center gap-2"
              >
                <UserCog className="w-3.5 h-3.5" />
                <span>Entrar al Panel Administrativo (admin / 0000)</span>
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => performLogin('cmendoza', '1234')}
                className="w-full py-2 px-3 bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 border border-slate-700"
              >
                <Store className="w-3.5 h-3.5" />
                <span>Entrar como Cajero Caja 03 (cmendoza / 1234)</span>
              </button>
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
                  placeholder="Admin: 0000 · Carlos: 1234 · María: 1111"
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
