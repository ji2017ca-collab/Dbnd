import puppeteer from 'puppeteer-core';
const b=await puppeteer.launch({executablePath:'/usr/bin/chromium',headless:'new',protocolTimeout:60000,args:['--no-sandbox','--disable-gpu','--use-gl=swiftshader'],defaultViewport:{width:1280,height:800}});
const p=await b.newPage(); const logs=[]; p.on('console',m=>{if(m.type()==='error'&&!/WebGL|GPU|Failed to fetch/.test(m.text())) logs.push(m.text())}); p.on('pageerror',e=>logs.push('PAGE '+e.message));
await p.goto('http://localhost:8099/index.html',{waitUntil:'domcontentloaded',timeout:30000}); await new Promise(r=>setTimeout(r,2500));
await p.evaluate(()=>document.querySelector('.pm-card [data-open]')?.click()); await new Promise(r=>setTimeout(r,2500));
const s=await p.evaluate(()=>({pm:document.getElementById('project-manager')?.className,ed:document.getElementById('editor')?.className,project:globalThis.__editor?.project?.name,scene:globalThis.__editor?.currentScenePath,rows:document.querySelectorAll('.tree-row').length,files:document.querySelectorAll('.file-row').length,renderer2:!!globalThis.__editor?.viewports?.renderer2d,renderer3:!!globalThis.__editor?.viewports?.renderer3d}));
await p.evaluate(()=>globalThis.__editor?.setScreen('2d')); await new Promise(r=>setTimeout(r,400));
await p.evaluate(()=>globalThis.__editor?.scriptEditor?.open(globalThis.__editor.fs.list_recursive('').find(x=>!x.dir&&x.path.endsWith('.gd'))?.path)); await new Promise(r=>setTimeout(r,400));
console.log(JSON.stringify(s,null,2)); console.log(logs.join('\n')||'NO_APP_ERRORS'); await b.close();
