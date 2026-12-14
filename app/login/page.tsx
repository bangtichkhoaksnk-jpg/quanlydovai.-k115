'use client';
import { FormEvent, useState } from 'react';


export default function LoginPage() {
  const [error,setError]=useState(''); const [loading,setLoading]=useState(false);
  async function login(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(loading)return;
    setLoading(true);setError('');
    const form=new FormData(e.currentTarget);
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),20000);
    try {
      const res=await fetch('/api/auth/login',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({username:form.get('username'),password:form.get('password')})});
      const json=await res.json();
      if(!res.ok||!json.ok){setError(json.error||'Chưa đăng nhập được.');return}
      window.location.replace('/mo');
    } catch {
      setError('Không nhận được phản hồi đăng nhập. Kiểm tra kết nối rồi thử lại.');
    } finally {clearTimeout(timeout);setLoading(false)}
  }
  return <main className="login-page"><form className="login-card" onSubmit={login}><div className="login-mark">115</div><h1>HỆ THỐNG QUẢN LÝ ĐỒ VẢI</h1><p>Bệnh viện Đa khoa 115 Nghệ An</p><label>Tài khoản<input name="username" type="text" defaultValue="ksnk.dk115" required autoFocus autoComplete="username" /></label><label>Mật khẩu<input name="password" type="password" required autoComplete="current-password" /></label>{error&&<div className="alert error">{error}</div>}<button className="btn primary" disabled={loading}>{loading?'Đang đăng nhập...':'Đăng nhập'}</button><small className="muted">Bản 14.12 · 02</small></form></main>
}
