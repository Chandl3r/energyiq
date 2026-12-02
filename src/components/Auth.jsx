// src/components/Auth.jsx
import { useState } from 'react';
import { signInWithGoogle, signInWithApple, isNative } from '../lib/authNative';
import { supabase } from '../lib/supabase';

const C = {
  bg:      '#080808',
  surface: '#111111',
  border:  '#1f1f1f',
  text:    '#f5f5f5',
  textDim: '#4b5563',
  amber:   '#f59e0b',
  amberDim:'#1c1503',
};

export default function Auth() {
  const [loadingGoogle, setLoadingGoogle] = useState(false);
  const [loadingApple,  setLoadingApple]  = useState(false);
  const [error,         setError]         = useState(null);
  // Accesso con email/password: discreto, pensato per l'account demo della revisione Apple (Guideline 2.1)
  const [showEmail,     setShowEmail]     = useState(false);
  const [email,         setEmail]         = useState('');
  const [password,      setPassword]      = useState('');
  const [loadingEmail,  setLoadingEmail]  = useState(false);
  const [isSignUp,      setIsSignUp]      = useState(false);   // false = accedi, true = crea account
  const [password2,     setPassword2]     = useState('');
  const [info,          setInfo]          = useState(null);     // messaggi positivi (es. email di conferma inviata)

  const handleSignInGoogle = async () => {
    try {
      setLoadingGoogle(true);
      setError(null);
      await signInWithGoogle();
    } catch (err) {
      setError(err.message ?? 'Errore durante il login con Google');
    } finally {
      if (!isNative) setLoadingGoogle(false);
    }
  };

  const handleSignInApple = async () => {
    try {
      setLoadingApple(true);
      setError(null);
      await signInWithApple(); 
    } catch (err) {
      setError(err.message ?? 'Errore durante il login con Apple');
    } finally {
      if (!isNative) setLoadingApple(false);
    }
  };

  const traduciErrore = (msg = '') => {
    if (msg === 'Invalid login credentials') return 'Email o password non corretti';
    if (/email not confirmed/i.test(msg)) return "Email non ancora confermata: apri il link che ti abbiamo inviato e poi accedi.";
    if (/already registered|already exists/i.test(msg)) return "Esiste già un account con questa email: accedi.";
    if (/rate limit/i.test(msg)) return 'Troppi tentativi, riprova tra qualche minuto.';
    if (/sending .*email|error sending/i.test(msg)) return "Non riusciamo a inviare l'email in questo momento. Riprova tra qualche minuto.";
    if (/password/i.test(msg) && /characters|weak|short/i.test(msg)) return 'Password troppo debole: usa almeno 8 caratteri.';
    if (/invalid.*email|email.*invalid/i.test(msg)) return 'Indirizzo email non valido.';
    return msg || 'Errore, riprova.';
  };

  // Password dimenticata: Supabase manda un link che apre la web app (energyiq-omega.vercel.app),
  // dove App.jsx riconosce l'evento PASSWORD_RECOVERY e mostra <NuovaPassword />.
  const handlePasswordDimenticata = async () => {
    setError(null); setInfo(null);
    if (!email.trim()) { setError('Scrivi prima la tua email qui sopra.'); return; }
    try {
      setLoadingEmail(true);
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: 'https://energyiq-omega.vercel.app' });
      if (error) throw error;
      setInfo(`Se ${email.trim()} è registrata, riceverai un'email con il link per scegliere una nuova password.`);
    } catch (err) {
      setError(traduciErrore(err.message));
    } finally {
      setLoadingEmail(false);
    }
  };

  const handleSignInEmail = async (e) => {
    e.preventDefault();
    setError(null); setInfo(null);
    if (isSignUp) {
      if (password.length < 8) { setError('La password deve avere almeno 8 caratteri.'); return; }
      if (password !== password2) { setError('Le due password non coincidono.'); return; }
    }
    try {
      setLoadingEmail(true);
      if (isSignUp) {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(), password,
          options: { emailRedirectTo: 'https://energyiq-omega.vercel.app' },
        });
        if (error) throw error;
        // Supabase non dà errore se l'email esiste già (anti-enumerazione): identities vuoto = già registrato
        if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          setError('Esiste già un account con questa email: accedi.');
          setIsSignUp(false);
        } else if (!data?.session) {
          // Conferma email attiva: l'utente deve aprire il link ricevuto
          setInfo(`Ti abbiamo inviato un'email a ${email.trim()}: apri il link di conferma e poi accedi qui.`);
          setIsSignUp(false); setPassword(''); setPassword2('');
        }
        // Se c'è già la sessione (conferma email disattivata) l'app entra da sola
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw error;
      }
    } catch (err) {
      setError(traduciErrore(err.message));
    } finally {
      setLoadingEmail(false);
    }
  };

  const isAnyLoading = loadingGoogle || loadingApple || loadingEmail;
  const inputStyle = {
    width: '100%', boxSizing: 'border-box', padding: '14px 16px', background: C.surface,
    border: `1px solid ${C.border}`, borderRadius: 14, color: C.text, fontSize: 15, outline: 'none',
    fontFamily: "'DM Sans', sans-serif",
  };

  return (
    <>
      {/* Reset globale specifico per la pagina di Auth per eliminare bordi bianchi e scrollbar */}
      <style>{`
        html, body {
          margin: 0;
          padding: 0;
          background-color: ${C.bg};
          width: 100vw;
          height: 100vh;
          overflow: hidden;
        }
      `}</style>

      <div style={{
        height:           '100vh',
        width:            '100vw',
        background:       C.bg,
        display:          'flex',
        flexDirection:    'column',
        alignItems:       'center',
        justifyContent:   'center',
        padding:          '0 24px',
        fontFamily:       "'DM Sans', sans-serif",
        boxSizing:        'border-box',
      }}>
        {/* Logo / titolo */}
        <div style={{ marginBottom: 48, textAlign: 'center' }}>
          <div style={{
            width:          64,
            height:         64,
            borderRadius:   20,
            background:     C.amberDim,
            border:         `2px solid ${C.amber}40`,
            display:        'flex',
            alignItems:     'center',
            justifyContent: 'center',
            margin:         '0 auto 20px',
            fontSize:       28,
          }}>⚡</div>
          <h1 style={{
            color:       C.text,
            fontSize:    28,
            fontWeight:  800,
            fontFamily:  "'Sora', sans-serif",
            margin:      '0 0 8px',
          }}>EnergyIQ</h1>
          <p style={{ color: C.textDim, fontSize: 14, margin: 0 }}>
            Monitora i tuoi consumi energetici
          </p>
        </div>

        <div style={{ width: '100%', maxWidth: 340, display: 'flex', flexDirection: 'column', gap: 12 }}>
          
          {/* Pulsante Apple */}
          <button
            onClick={handleSignInApple}
            disabled={isAnyLoading}
            style={{
              width:          '100%',
              padding:        '16px 20px',
              background:     loadingApple ? C.surface : '#ffffff',
              border:         `1px solid ${C.border}`,
              borderRadius:   16,
              cursor:         isAnyLoading ? 'default' : 'pointer',
              display:        'flex',
              alignItems:     'center',
              justifyContent: 'center',
              gap:            12,
              transition:     'opacity .2s',
              opacity:        isAnyLoading && !loadingApple ? 0.6 : 1,
            }}
          >
            {!loadingApple && (
              <svg width="20" height="20" viewBox="0 0 384 512" style={{ marginTop: -2 }}>
                <path fill="#000000" d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z"/>
              </svg>
            )}
            <span style={{ color: loadingApple ? C.textDim : '#000000', fontSize: 15, fontWeight: 600 }}>
              {loadingApple ? 'Connessione in corso…' : 'Accedi con Apple'}
            </span>
          </button>

          {/* Pulsante Google */}
          <button
            onClick={handleSignInGoogle}
            disabled={isAnyLoading}
            style={{
              width:          '100%',
              padding:        '16px 20px',
              background:     loadingGoogle ? C.surface : C.surface,
              border:         `1px solid ${C.border}`,
              borderRadius:   16,
              cursor:         isAnyLoading ? 'default' : 'pointer',
              display:        'flex',
              alignItems:     'center',
              justifyContent: 'center',
              gap:            12,
              transition:     'opacity .2s',
              opacity:        isAnyLoading && !loadingGoogle ? 0.6 : 1,
            }}
          >
            {!loadingGoogle && (
              <svg width="20" height="20" viewBox="0 0 48 48">
                <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
                <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
                <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
                <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.18 1.48-4.97 2.35-8.16 2.35-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
              </svg>
            )}
            <span style={{ color: loadingGoogle ? C.textDim : C.text, fontSize: 15, fontWeight: 600 }}>
              {loadingGoogle ? 'Connessione in corso…' : 'Accedi con Google'}
            </span>
          </button>

          {/* Accesso con email (link discreto) */}
          {!showEmail ? (
            <button onClick={() => { setShowEmail(true); setError(null); }} disabled={isAnyLoading}
              style={{ background: 'none', border: 'none', color: C.textDim, fontSize: 13, cursor: 'pointer', padding: 8, marginTop: 4 }}>
              Accedi o registrati con email
            </button>
          ) : (
            <form onSubmit={handleSignInEmail} style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8 }}>
              <input type="email" autoComplete="username" inputMode="email" autoCapitalize="none" placeholder="Email"
                value={email} onChange={e => setEmail(e.target.value)} required style={inputStyle} />
              <input type="password" autoComplete={isSignUp ? 'new-password' : 'current-password'}
                placeholder={isSignUp ? 'Password (almeno 8 caratteri)' : 'Password'}
                value={password} onChange={e => setPassword(e.target.value)} required style={inputStyle} />
              {isSignUp && (
                <input type="password" autoComplete="new-password" placeholder="Ripeti password"
                  value={password2} onChange={e => setPassword2(e.target.value)} required style={inputStyle} />
              )}
              <button type="submit" disabled={isAnyLoading}
                style={{ width: '100%', padding: '14px 20px', background: C.amber, border: 'none', borderRadius: 14,
                  color: '#000', fontSize: 15, fontWeight: 700, cursor: isAnyLoading ? 'default' : 'pointer', opacity: isAnyLoading && !loadingEmail ? 0.6 : 1 }}>
                {loadingEmail ? (isSignUp ? 'Creazione account…' : 'Accesso in corso…') : (isSignUp ? 'Crea account' : 'Accedi')}
              </button>
              <button type="button" disabled={isAnyLoading}
                onClick={() => { setIsSignUp(v => !v); setError(null); setInfo(null); setPassword2(''); }}
                style={{ background: 'none', border: 'none', color: C.textDim, fontSize: 13, cursor: 'pointer', padding: 6 }}>
                {isSignUp ? 'Hai già un account? Accedi' : 'Non hai un account? Registrati'}
              </button>
              {!isSignUp && (
                <button type="button" disabled={isAnyLoading} onClick={handlePasswordDimenticata}
                  style={{ background: 'none', border: 'none', color: C.textDim, fontSize: 12, cursor: 'pointer', padding: 2 }}>
                  Password dimenticata?
                </button>
              )}
            </form>
          )}

        </div>

        {error && (
          <p style={{ color: '#ef4444', fontSize: 12, marginTop: 16, textAlign: 'center' }}>
            {error}
          </p>
        )}
        {info && (
          <p style={{ color: '#22c55e', fontSize: 12, marginTop: 16, textAlign: 'center', maxWidth: 320, lineHeight: 1.5 }}>
            {info}
          </p>
        )}

        <p style={{ color: C.textDim, fontSize: 11, marginTop: 32, textAlign: 'center', maxWidth: 280, lineHeight: 1.6 }}>
          Accedendo accetti i Termini di Servizio.<br />
          I tuoi dati non vengono mai venduti a terzi.
        </p>
      </div>
    </>
  );
}
// Schermata mostrata dopo aver aperto il link "password dimenticata" (evento PASSWORD_RECOVERY)
export function NuovaPassword({ onDone }) {
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(false);
  const inputStyle = {
    width: '100%', boxSizing: 'border-box', padding: '14px 16px', background: C.surface,
    border: `1px solid ${C.border}`, borderRadius: 14, color: C.text, fontSize: 15, outline: 'none',
    fontFamily: "'DM Sans', sans-serif",
  };
  const salva = async (e) => {
    e.preventDefault(); setErr(null);
    if (p1.length < 8) { setErr('La password deve avere almeno 8 caratteri.'); return; }
    if (p1 !== p2) { setErr('Le due password non coincidono.'); return; }
    setLoading(true);
    const { error } = await supabase.auth.updateUser({ password: p1 });
    setLoading(false);
    if (error) { setErr(error.message); return; }
    setMsg("Password aggiornata! Ora puoi accedere all'app con la nuova password.");
  };
  return (
    <div style={{ minHeight: '100vh', background: C.bg, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '0 24px', fontFamily: "'DM Sans', sans-serif" }}>
      <h1 style={{ color: C.text, fontSize: 24, fontWeight: 800, fontFamily: "'Sora', sans-serif", margin: '0 0 8px' }}>Nuova password</h1>
      <p style={{ color: C.textDim, fontSize: 14, margin: '0 0 24px', textAlign: 'center' }}>Scegli una nuova password per il tuo account EnergyIQ</p>
      {msg ? (
        <>
          <p style={{ color: '#22c55e', fontSize: 14, textAlign: 'center', maxWidth: 320 }}>{msg}</p>
          <button onClick={onDone} style={{ marginTop: 16, padding: '14px 24px', background: C.amber, border: 'none', borderRadius: 14, color: '#000', fontWeight: 700, fontSize: 15, cursor: 'pointer' }}>Continua</button>
        </>
      ) : (
        <form onSubmit={salva} style={{ width: '100%', maxWidth: 340, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input type="password" autoComplete="new-password" placeholder="Nuova password (almeno 8 caratteri)" value={p1} onChange={e => setP1(e.target.value)} required style={inputStyle} />
          <input type="password" autoComplete="new-password" placeholder="Ripeti la nuova password" value={p2} onChange={e => setP2(e.target.value)} required style={inputStyle} />
          <button type="submit" disabled={loading} style={{ padding: '14px 20px', background: C.amber, border: 'none', borderRadius: 14, color: '#000', fontSize: 15, fontWeight: 700, cursor: 'pointer' }}>
            {loading ? 'Salvataggio…' : 'Salva nuova password'}
          </button>
          {err && <p style={{ color: '#ef4444', fontSize: 12, textAlign: 'center' }}>{err}</p>}
        </form>
      )}
    </div>
  );
}
