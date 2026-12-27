import React, {useEffect, useState} from 'react';
import {adminApi} from '../../utils/api.js';

const path = '/admin/noeulcl';
export function NoeulCLPanel() {
  const [ticket] = useState(() => window.location.hash.slice(1).match(/^noeulcl=([a-zA-Z0-9_-]{80,1500})$/)?.[1] || '');
  const [account,setAccount] = useState('');
  const [state,setState] = useState(null);
  const [notice,setNotice] = useState('');
  const [busy,setBusy] = useState(false);
  useEffect(()=>{
    let active=true;
    if(ticket) window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search);
    (async()=>{
      try {
        const status=await adminApi.get(path);
        if(!active)return;
        setState(status);
        if(ticket&&!status.connected) {
          const result=await adminApi.post(path,{action:'preview',ticket});
          if(active)setAccount(result.email);
        }
      } catch {
        if(active)setNotice(ticket?'요청을 확인하지 못했습니다. NoeulCL에서 연결을 다시 시작해 주세요.':'연결 정보를 불러오지 못했습니다.');
      }
    })();
    return ()=>{active=false;};
  },[ticket]);
  async function change(action) {
    if(busy)return;
    if(action==='revoke'&&!window.confirm('NoeulCL이 더 이상 주문을 읽을 수 없게 됩니다. 기존에 가져간 주문은 유지됩니다. 연결을 해제할까요?'))return;
    setBusy(true);
    try {
      const result=await adminApi.post(path,action==='approve'?{action,ticket,email:account}:{action,expires:state.expires});
      setState(result);
      setAccount('');
      setNotice(result.connected?'승인 완료 · NoeulCL로 돌아가 승인 확인을 눌러 주세요.':'연결을 해제했습니다.');
    } catch {
      setNotice('요청이 만료되었거나 연결 상태가 변경되었습니다. 새로고침 후 다시 확인해 주세요.');
    } finally {setBusy(false);}
  }
  const linked=state?.connected;
  return <section className="adm-card" style={{padding:'18px 22px',marginBottom:18,display:'grid',gap:10}}>
    <strong>NoeulCL · 자사몰 주문 조회</strong>
    <div style={{fontSize:14,lineHeight:1.6}}>
      {linked ? (state.expires>Date.now()?'연결 중':'만료됨')+' · '+new Date(state.expires).toLocaleDateString('ko-KR',{timeZone:'Asia/Seoul'})+'까지' :
       account ? <><b>{account}</b> 계정에서 연동을 요청했습니다. 내 계정인지 확인하세요.<br/>
       승인하면 90일간 자사몰 주문번호, 수령인 이름, 연락처, 상품명과 품번, 옵션, 수량, 결제 금액과 상태, 확인된 환불액, 주문 상태와 운송장 정보가 해당 계정으로 전송됩니다. 주문 변경이나 결제 권한은 부여되지 않습니다.</> :
       state ? 'NoeulCL의 채널 관리에서 연결을 시작하세요.' : '연결 확인 중…'}
    </div>
    {notice&&<div role="status">{notice}</div>}
    {linked ? <button type="button" className="adm-btn" style={{justifySelf:'start'}} disabled={busy} onClick={()=>change('revoke')}>NoeulCL 연결 해제</button> :
      account && <button type="button" className="adm-btn adm-btn-primary" style={{justifySelf:'start'}} disabled={busy} onClick={()=>change('approve')}>이 계정에 주문 조회 허용</button>}
  </section>;
}
