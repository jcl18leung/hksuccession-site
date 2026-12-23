// Deployment candidate; never enable until the destination, consent notice and test data are validated.
const response=(status,code)=>new Response(JSON.stringify({ok:status===200,code}),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export async function handleSellerIntake(request,env,fetcher=fetch){
  if(request.method!=='POST')return response(405,'method_not_allowed');
  const origin=request.headers.get('Origin');
  if(!env.INTAKE_ALLOWED_ORIGIN||origin!==env.INTAKE_ALLOWED_ORIGIN)return response(403,'origin_denied');
  if(env.INTAKE_ENABLED!=='yes'||!env.TURNSTILE_SECRET_KEY||!env.COMPOUND_INTAKE_SECRET||env.COMPOUND_INTAKE_SECRET.length<32||!env.NOTICE_VERSION||!env.TURNSTILE_HOSTNAME)return response(503,'intake_unavailable');
  if(!request.headers.get('Content-Type')?.startsWith('application/json'))return response(415,'invalid_type');
  let stage='request';
  try{
    const reader=request.body?.getReader();if(!reader)return response(400,'invalid_request');
    let bytes=0,chunks=[];while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>12000){await reader.cancel();return response(413,'too_large')}chunks.push(value)}
    const buf=new Uint8Array(bytes);let o=0;for(const value of chunks){buf.set(value,o);o+=value.length}
    const p=JSON.parse(new TextDecoder().decode(buf));
    if(!p||typeof p!=='object'||Array.isArray(p)||p.honey||p.consent!==true||p.notice_version!==env.NOTICE_VERSION)return response(400,'invalid_request');
    stage='fields';
    const clean=(k,max,required=true)=>{const v=p[k];if(typeof v!=='string'||v.length>max||(required&&!v.trim()))throw Error(k);return v.trim()};
    const token=clean('turnstile_token',2048),key=clean('submission_key',100),name=clean('name',150),contact=clean('contact',250),language=clean('language',10),sector=clean('sector',150,false),seller_goals=clean('seller_goals',2000,false),landing_page=clean('landing_page',300);
    if(!/^[0-9a-f-]{36}$/i.test(key)||!['en','zh-Hant','zh-Hans'].includes(language)||!['/','/en/','/zh-hans/'].includes(landing_page))return response(400,'invalid_request');
    stage='verification';
    const verificationForm = new URLSearchParams({
      secret:env.TURNSTILE_SECRET_KEY,response:token,idempotency_key:key
    });
    let verdict;
    for(let attempt=0;attempt<2;attempt++){
      try{
        const verify=await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
          method:'POST',
          headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json'},
          body:verificationForm.toString(),
          signal:AbortSignal.timeout(4000),
          redirect:'error'
        });
        if(!verify.ok)throw new Error('Siteverify unavailable');
        verdict=await verify.json();
        if(!verdict?.['error-codes']?.includes('internal-error'))break;
        verdict=null;
      }catch{
        verdict=null;
      }
    }
    if(!verdict)return response(503,'verification_unavailable');
    if(verdict.success!==true||verdict.hostname!==env.TURNSTILE_HOSTNAME||verdict.action!=='seller_intake')return response(403,'verification_failed');
    // The production Worker has exactly one private intake destination.
    const endpoint='https://app.hksuccession.com/bridge/seller-intake';
    const payload={submission_key:key,name,contact,language,sector,seller_goals,landing_page,notice_version:env.NOTICE_VERSION,consent:true};
    stage='bridge';
    const upstream=await fetcher(endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Intake-Secret':env.COMPOUND_INTAKE_SECRET},body:JSON.stringify(payload),redirect:'error'});
    if(!upstream.ok)return response(503,'intake_unavailable');
    const result=await upstream.json();
    return result.received===true?response(200,'received'):response(503,'intake_unavailable');
  }catch(error){
    if(stage==='fields'){
      const field=error instanceof Error?error.message:'';
      const fields=['turnstile_token','submission_key','name','contact','language','sector','seller_goals','landing_page'];
      return response(400,fields.includes(field)?'invalid_'+field:'invalid_fields');
    }
    if(stage==='bridge'||stage==='verification')return response(503,stage+'_unavailable');
    return response(400,'invalid_request');
  }
}
export const onRequestPost=({request,env})=>handleSellerIntake(request,env);
