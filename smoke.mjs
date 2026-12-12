import puppeteer from 'puppeteer-core';
const b=await puppeteer.launch({executablePath:'/usr/bin/chromium',headless:'new',protocolTimeout:120000,args:['--no-sandbox','--disable-gpu','--use-gl=swiftshader'],defaultViewport:{width:1280,height:800}});
const p=await b.newPage(); const logs=[]; p.on('console',m=>{if(m.type()==='error') logs.push(m.text())}); p.on('pageerror',e=>logs.push('PAGE '+e.message));
await p.goto('http://localhost:8099/index.html',{waitUntil:'domcontentloaded',timeout:30000});
await new Promise(r=>setTimeout(r,5000));
console.log(JSON.stringify(await p.evaluate(()=>({boot:document.getElementById('boot-screen')?.className,pm:document.getElementById('project-manager')?.className,ed:document.getElementById('editor')?.className,classes:globalThis.ClassDB?.get_class_list?.().length,editor:!!globalThis.__editor,project:globalThis.__editor?.project?.name,rows:document.querySelectorAll('.pm-card').length})),null,2));
console.log(logs.filter(x=>!/Failed to fetch dynamically imported module/.test(x)).slice(0,30).join('\n')||'NO_ERRORS');
await b.close();
