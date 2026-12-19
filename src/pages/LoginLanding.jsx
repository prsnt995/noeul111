import React, { useState } from 'react';
import './loginLanding.css';
export function LoginLanding({ email, setEmail, password, setPassword, onLogin, onGoogle, busy, errorMsg }) {
  const [visible, setVisible] = useState(false);
  return (
    <main className="noeul-entry">
      <form onSubmit={onLogin}>
        <svg className="sun" viewBox="0 0 60 36" aria-hidden="true">
          <path d="M9 23a21 21 0 0 1 42 0" fill="#b45e3e" />
          <path d="M1 25h58M11 29h38M21 33h18" fill="none" stroke="#b45e3e" strokeWidth="1.5" />
        </svg>
        <h1>NOEUL</h1>
        <label htmlFor="email">이메일</label>
        <input
          id="email"
          type="email"
          placeholder="이메일 주소를 입력해 주세요"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <label htmlFor="pw">비밀번호</label>
        <div className="pass">
          <input
            type={visible ? 'text' : 'password'}
            id="pw"
            placeholder="비밀번호를 입력해 주세요"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button
            className="eye"
            aria-label="비밀번호 보기"
            type="button"
            aria-pressed={visible}
            onClick={() => setVisible(!visible)}
          >
            <svg viewBox="0 0 24 24" width="20" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M2 12Q12 -3 22 12Q12 27 2 12Z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
        </div>
        <button className="primary" type="submit" disabled={busy}>
          로그인
        </button>
        <div className="or">또는</div>
        <button className="google" type="button" onClick={onGoogle} disabled={busy}>
          <svg width="18" viewBox="0 0 24 24" fill="none" strokeWidth="4.5">
            <path stroke="#4285f4" d="M12 12h9.4q.4 5-3.4 7.6" />
            <path stroke="#34a853" d="M18 19.6A9.7 9.7 0 0 1 3.3 16" />
            <path stroke="#fbbc05" d="M3.3 16a9.7 9.7 0 0 1 0-8" />
            <path stroke="#ea4335" d="M3.3 8A9.7 9.7 0 0 1 18.5 5" />
          </svg>
          Google로 로그인
        </button>
        <output aria-live="polite">{errorMsg}</output>
        <address>
          <span>Parshant Tanwar</span>
          <a href="tel:01083615305">
            <svg
              width="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinejoin="round"
            >
              <path d="M4 3h5l2 5-3 3q2 4 6 6l3-3 5 2v4q0 2-3 2C10 21 3 14 2 5q0-2 2-2Z" />
            </svg>
            010-8361-5305
          </a>
        </address>
      </form>
    </main>
  );
}
