import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { AuralisLogo } from './AuralisLogo'

export function Auth() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isSignUp, setIsSignUp] = useState(false)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')

  const handleGoogle = async () => {
    setLoading(true)
    setMessage('')
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin },
    })
    if (error) {
      setMessage(error.message)
      setLoading(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setMessage('')
    const { error } = isSignUp
      ? await supabase.auth.signUp({ email, password })
      : await supabase.auth.signInWithPassword({ email, password })

    if (error) {
      setMessage(error.message)
    } else if (isSignUp) {
      setMessage('Cuenta creada. Si Supabase pide confirmación, revisa tu correo.')
    }
    setLoading(false)
  }

  return (
    <div className="relative min-h-screen bg-[#09090B] text-zinc-100 flex items-center justify-center p-4 overflow-hidden">
      {/* Luces ambientales Aurora */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-40 left-1/2 -translate-x-1/2 w-[780px] h-[420px] rounded-full bg-violet-600/20 blur-[130px]" />
        <div className="absolute bottom-[-160px] right-[-120px] w-[460px] h-[460px] rounded-full bg-indigo-600/15 blur-[130px]" />
      </div>

      <div className="relative w-full max-w-sm glass-panel rounded-3xl p-7 space-y-6">
        <div className="flex flex-col items-center text-center gap-3">
          <AuralisLogo size="lg" />
          <p className="text-xs text-zinc-400">
            Separación de stems con IA, mastering y producción en la nube
          </p>
        </div>

        <button
          type="button"
          onClick={handleGoogle}
          disabled={loading}
          className="w-full py-2.5 px-4 bg-white hover:bg-zinc-200 text-zinc-900 disabled:opacity-50 rounded-xl text-sm font-medium flex items-center justify-center gap-2.5 transition cursor-pointer shadow-lg shadow-black/30"
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24">
            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
          </svg>
          Continuar con Google
        </button>

        <div className="relative flex items-center">
          <div className="flex-grow border-t border-white/10" />
          <span className="mx-3 text-[11px] text-zinc-500">o con correo</span>
          <div className="flex-grow border-t border-white/10" />
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <input
            type="email"
            required
            placeholder="tu@correo.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full px-3.5 py-2.5 bg-black/40 border border-white/10 rounded-xl text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-violet-500/70 transition"
          />
          <input
            type="password"
            required
            minLength={6}
            placeholder="Contraseña (mín. 6 caracteres)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full px-3.5 py-2.5 bg-black/40 border border-white/10 rounded-xl text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-violet-500/70 transition"
          />
          <button
            disabled={loading}
            className="w-full py-2.5 bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 disabled:opacity-50 rounded-xl text-sm font-medium text-white transition cursor-pointer glow-violet"
          >
            {loading ? 'Cargando...' : isSignUp ? 'Crear cuenta' : 'Entrar al Studio'}
          </button>
        </form>

        {message && <p className="text-xs text-amber-300 text-center">{message}</p>}

        <button
          onClick={() => setIsSignUp(!isSignUp)}
          className="w-full text-xs text-zinc-400 hover:text-violet-300 transition cursor-pointer"
        >
          {isSignUp ? '¿Ya tienes cuenta? Inicia sesión' : '¿Primera vez? Crea tu cuenta'}
        </button>
      </div>
    </div>
  )
}
