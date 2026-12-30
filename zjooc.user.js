// ==UserScript==
// @name         在浙学答题助手
// @namespace    local.zjooc.helper
// @version      3.7.4
// @description  在浙学全站可用：章节测试整卷采集与复制、AI 一键作答、自动填涂与校验；页内可折叠日志悬浮窗、考前准备一键检测、一键生成脱敏诊断；默认不自动交卷
// @match        https://*.zjooc.cn/*
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @connect      ark.cn-beijing.volces.com
// @connect      api.deepseek.com
// @connect      dashscope.aliyuncs.com
// @connect      aliyuncs.com
// @connect      fastly.jsdelivr.net
// @connect      *
// @updateURL    https://fastly.jsdelivr.net/gh/Dock-2035/zjooc-helper@main/zjooc.user.js
// @downloadURL  https://fastly.jsdelivr.net/gh/Dock-2035/zjooc-helper@main/zjooc.user.js
// ==/UserScript==

(function()
{
    'use strict';

    var W=(typeof unsafeWindow!=='undefined'&&unsafeWindow)?unsafeWindow:window;
    function examIdFromPath(path)
    {
        var m=String(path||location.pathname).match(/\/singleQuestion\/do\/([^\/?#]+)/);
        return m?m[1]:'';
    }
    function isQuizPath(path)
    {
        return !!examIdFromPath(path||location.pathname);
    }
    var examId=examIdFromPath()||'default';
    var KEY=isQuizPath()?'zjooc_quiz_'+examId:'zjooc_quiz_page';
    var CFGKEY='zjooc_quiz_cfg';
    var CFG_STORE='zjooc_quiz_cfg_v374';
    var DEV_SALT_KEY='zjooc_quiz_dev_salt_v374';
    var NOTICE_KEY='zjooc_quiz_notice_v374';
    var LOGKEY='zjooc_helper_log';
    var LOGMAX=300;
    var VER='3.7.4';
    var UPDATE_URL='https://fastly.jsdelivr.net/gh/Dock-2035/zjooc-helper@main/zjooc.user.js';
    var UPDATE_API='https://api.github.com/repos/Dock-2035/zjooc-helper/contents/zjooc.user.js?ref=main';
    var UPDATE_MIRRORS=['https://fastly.jsdelivr.net/gh/Dock-2035/zjooc-helper@main/zjooc.user.js','https://testingcf.jsdelivr.net/gh/Dock-2035/zjooc-helper@main/zjooc.user.js','https://gcore.jsdelivr.net/gh/Dock-2035/zjooc-helper@main/zjooc.user.js'];
    var LOCAL_GRANTS=['GM_xmlhttpRequest','GM_setClipboard','GM_getValue','GM_setValue','unsafeWindow'];
    var LOCAL_CONNECTS=['ark.cn-beijing.volces.com','api.deepseek.com','dashscope.aliyuncs.com','aliyuncs.com','fastly.jsdelivr.net','*'];
    var HAS_GM_STORE=typeof GM_getValue==='function'&&typeof GM_setValue==='function';
    var store={ts:Date.now(),items:{}};
    var cfg={provider:'ark',base:'https://ark.cn-beijing.volces.com/api/v3',model:'',key:'',effort:'mid',aimode:'direct'};
    var mode='idle';
    var answers={};
    var lastReq=null;

    function storeGet(k,d)
    {
        try
        {
            if(HAS_GM_STORE) return GM_getValue(k,d);
            var v=localStorage.getItem(k);
            return v===null?d:v;
        }
        catch(e){ return d; }
    }

    function storeSet(k,v)
    {
        try
        {
            if(HAS_GM_STORE) GM_setValue(k,v);
            else localStorage.setItem(k,v);
        }
        catch(e){}
    }

    function utf8Encode(s)
    {
        if(typeof TextEncoder!=='undefined') return new TextEncoder().encode(String(s));
        var bin=unescape(encodeURIComponent(String(s)));
        var out=new Uint8Array(bin.length);
        for(var i=0;i<bin.length;i++) out[i]=bin.charCodeAt(i);
        return out;
    }

    function utf8Decode(bytes)
    {
        if(typeof TextDecoder!=='undefined') return new TextDecoder().decode(bytes);
        var s='';
        for(var i=0;i<bytes.length;i++) s+=String.fromCharCode(bytes[i]);
        return decodeURIComponent(escape(s));
    }

    function bytesToB64(bytes)
    {
        var bin='';
        for(var i=0;i<bytes.length;i++) bin+=String.fromCharCode(bytes[i]);
        return btoa(bin);
    }

    function b64ToBytes(s)
    {
        var bin=atob(String(s||''));
        var out=new Uint8Array(bin.length);
        for(var i=0;i<bin.length;i++) out[i]=bin.charCodeAt(i);
        return out;
    }

    function xorBytes(bytes,keyBytes)
    {
        var out=new Uint8Array(bytes.length);
        var s=0x811c9dc5;
        for(var i=0;i<bytes.length;i++)
        {
            s^=keyBytes[i%keyBytes.length]+i;
            s=Math.imul(s,16777619)>>>0;
            out[i]=bytes[i]^(s&255)^keyBytes[(i*7)%keyBytes.length];
        }
        return out;
    }

    function getDeviceSalt()
    {
        var salt=storeGet(DEV_SALT_KEY,'');
        if(salt) return salt;
        var bytes=new Uint8Array(16);
        try
        {
            if(typeof crypto!=='undefined'&&crypto.getRandomValues) crypto.getRandomValues(bytes);
            else for(var i=0;i<bytes.length;i++) bytes[i]=Math.floor(Math.random()*256);
        }
        catch(e){ for(var j=0;j<bytes.length;j++) bytes[j]=Math.floor(Math.random()*256); }
        salt=bytesToB64(bytes);
        storeSet(DEV_SALT_KEY,salt);
        return salt;
    }

    function encodeCfg(obj)
    {
        var keyBytes=utf8Encode('zjooc-helper-v374|'+getDeviceSalt());
        return bytesToB64(xorBytes(utf8Encode(JSON.stringify(obj)),keyBytes));
    }

    function decodeCfg(str)
    {
        var keyBytes=utf8Encode('zjooc-helper-v374|'+getDeviceSalt());
        return JSON.parse(utf8Decode(xorBytes(b64ToBytes(str),keyBytes)));
    }

    function loadSavedCfg()
    {
        try
        {
            var raw=storeGet(CFG_STORE,'');
            if(raw)
            {
                var dec=decodeCfg(raw);
                if(dec&&typeof dec==='object') return dec;
            }
        }
        catch(e){}
        try
        {
            var legacy=JSON.parse(localStorage.getItem(CFGKEY)||'null');
            if(legacy&&typeof legacy==='object')
            {
                Object.keys(cfg).forEach(function(k){ if(legacy[k]!==undefined) cfg[k]=legacy[k]; });
                saveCfg();
                try{ localStorage.removeItem(CFGKEY); }catch(e){}
                return cfg;
            }
        }
        catch(e){}
        return null;
    }

    function noticeAcked()
    {
        return storeGet(NOTICE_KEY,'')==='1';
    }

    function ackNotice()
    {
        storeSet(NOTICE_KEY,'1');
    }

    try
    {
        var saved=JSON.parse(localStorage.getItem(KEY)||'null');
        if(saved&&saved.ts&&Date.now()-saved.ts<4*3600*1000&&saved.items) store=saved;
    }
    catch(e){}

    var savedCfg=loadSavedCfg();
    if(savedCfg&&typeof savedCfg==='object')
    {
        Object.keys(cfg).forEach(function(k){ if(savedCfg[k]!==undefined) cfg[k]=savedCfg[k]; });
    }

    var PROVIDERS={
        ark:{base:'https://ark.cn-beijing.volces.com/api/v3',model:'doubao-seed-1-6-250615'},
        qwen:{base:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen-plus'},
        deepseek:{base:'https://api.deepseek.com/v1',model:'deepseek-chat'},
        custom:{base:'',model:''}
    };

    function save()
    {
        try { localStorage.setItem(KEY,JSON.stringify(store)); } catch(e){}
    }

    function syncExamRoute()
    {
        var id=examIdFromPath();
        if(!id||(id===examId&&KEY==='zjooc_quiz_'+id)) return false;
        examId=id;
        KEY='zjooc_quiz_'+examId;
        store={ts:Date.now(),items:{}};
        try
        {
            var saved=JSON.parse(localStorage.getItem(KEY)||'null');
            if(saved&&saved.ts&&Date.now()-saved.ts<4*3600*1000&&saved.items) store=saved;
        }
        catch(e){}
        return true;
    }

    function saveCfg()
    {
        try
        {
            storeSet(CFG_STORE,encodeCfg(cfg));
            try { localStorage.removeItem(CFGKEY); } catch(e){}
        }
        catch(e){}
    }

    function pad2(n)
    {
        return n<10?'0'+n:String(n);
    }

    function timeStr(ts)
    {
        var d=new Date(ts||Date.now());
        return d.getFullYear()+'-'+pad2(d.getMonth()+1)+'-'+pad2(d.getDate())+' '+pad2(d.getHours())+':'+pad2(d.getMinutes())+':'+pad2(d.getSeconds());
    }

    function maskExamId(id)
    {
        var s=String(id||'');
        if(!s||s==='default') return '***';
        return '***'+s.slice(-4);
    }

    function sanitizeLogText(tag,msg)
    {
        var s=String(msg===undefined?'':msg);
        s=s.replace(/模型返回答案：[^\n]*/g,'模型返回答案：内容已隐藏（不记录）');
        s=s.replace(/模型返回无法识别：[^\n]*/g,'模型返回无法识别（内容已隐藏）');
        s=s.replace(/解析答案串成功，共 (\d+) 题：[^\n]*/g,'解析答案串成功，共 $1 题（答案内容不记录）');
        s=s.replace(/第 (\d+) 题已填并核对选项通过：[^\n]*/g,'第 $1 题已填并核对选项通过');
        s=s.replace(/答案不在当前选项里：[^\n]*/g,'答案不在当前选项里');
        s=s.replace(/判断题答案应为对\/错：[^\n]*/g,'判断题答案格式不符');
        s=s.replace(/单选题收到多个答案：[^\n]*/g,'单选题收到多个答案');
        s=s.replace(/选项状态不符：[^\n]*/g,'选项状态不符（选项内容不记录）');
        s=s.replace(/试卷标识\s*[^）\n]*/g,'当前为答题页');
        s=s.replace(/sk-[A-Za-z0-9_-]{8,}/g,'sk-***');
        s=s.replace(/Bearer\s+[A-Za-z0-9._~+\/=-]{8,}/gi,'Bearer ***');
        try
        {
            var keys=[];
            if(typeof cfg!=='undefined'&&cfg&&cfg.key) keys.push(String(cfg.key));
            if(typeof root!=='undefined'&&root&&root.getElementById)
            {
                var el=root.getElementById('key');
                if(el&&el.value) keys.push(String(el.value));
            }
            keys.forEach(function(k){ if(k&&k.length>=6) s=s.split(k).join('***'); });
        }
        catch(e){}
        return s;
    }

    function sanitizeLogEntry(e)
    {
        return {ts:e.ts,examId:maskExamId(e.examId),level:e.level||'info',tag:e.tag||'操作',msg:sanitizeLogText(e.tag,e.msg)};
    }

    function readLogs()
    {
        try
        {
            var arr=JSON.parse(localStorage.getItem(LOGKEY)||'[]');
            if(!Array.isArray(arr)) return [];
            return arr.filter(function(e){ return e&&typeof e==='object'&&e.ts&&e.msg!==undefined; }).map(sanitizeLogEntry);
        }
        catch(e){ return []; }
    }

    function writeLogs(arr)
    {
        try { localStorage.setItem(LOGKEY,JSON.stringify(arr)); } catch(e){}
    }

    function migrateLogs()
    {
        try
        {
            var raw=localStorage.getItem(LOGKEY);
            if(!raw) return;
            var arr=JSON.parse(raw);
            if(!Array.isArray(arr)) return;
            var clean=arr.filter(function(e){ return e&&typeof e==='object'&&e.ts&&e.msg!==undefined; }).map(sanitizeLogEntry);
            if(JSON.stringify(clean)!==JSON.stringify(arr)) localStorage.setItem(LOGKEY,JSON.stringify(clean));
        }
        catch(e){}
    }

    function updateLogCount()
    {
        try
        {
            var b=root.getElementById('openLog');
            if(b) b.textContent='查看日志悬浮窗（'+readLogs().length+'）';
            renderLogList();
        }
        catch(e){}
    }

    function addLog(tag,msg,level)
    {
        var arr=readLogs();
        arr.push({ts:Date.now(),examId:maskExamId(examId),level:level||'info',tag:tag||'操作',msg:sanitizeLogText(tag,msg)});
        if(arr.length>LOGMAX) arr=arr.slice(arr.length-LOGMAX);
        writeLogs(arr);
        updateLogCount();
    }

    function formatLogLine(e)
    {
        return '['+timeStr(e.ts)+'] ['+(e.tag||'操作')+'] '+(e.msg||'');
    }

    function legacyCopy(t)
    {
        try
        {
            var ta=document.createElement('textarea');
            ta.value=t;
            ta.style.position='fixed';
            ta.style.top='-9999px';
            ta.style.opacity='0';
            document.body.appendChild(ta);
            ta.select();
            var ok=document.execCommand('copy');
            ta.remove();
            return !!ok;
        }
        catch(e){ return false; }
    }

    function copyPlain(t)
    {
        if(!t) return Promise.resolve(false);
        if(typeof GM_setClipboard==='function')
        {
            try { GM_setClipboard(t,'text'); return Promise.resolve(true); } catch(e){}
        }
        if(navigator.clipboard&&navigator.clipboard.writeText)
        {
            return navigator.clipboard.writeText(t).then(function(){ return true; }).catch(function(){ return legacyCopy(t); });
        }
        return Promise.resolve(legacyCopy(t));
    }

    function sleep(ms)
    {
        return new Promise(function(res){ setTimeout(res,ms); });
    }

    function getInputs()
    {
        var list=[];
        var groups=document.querySelectorAll('.el-radio,.el-checkbox,.ant-radio-wrapper,.ant-checkbox-wrapper');
        for(var i=0;i<groups.length;i++)
        {
            var inp=groups[i].querySelector('input[type=radio],input[type=checkbox]');
            if(inp&&!inp.disabled) list.push(inp);
        }
        if(list.length) return list;
        var all=document.querySelectorAll('input[type=radio],input[type=checkbox]');
        for(var j=0;j<all.length;j++)
        {
            var it=all[j];
            if(it.disabled) continue;
            var info=rowInfo(it);
            if(info&&info.text) list.push(it);
        }
        return list;
    }

    function optionLetter(t)
    {
        var s=(t||'').replace(/\s+/g,'');
        var m=s.match(/^[^\w]{0,3}([A-H])[.．、:：]/);
        return m?m[1]:'';
    }

    function isMultiType(t)
    {
        return /多选|不定项|多项选择/.test(t||'');
    }

    function isJudgeType(t)
    {
        return /判断|是非|正误/.test(t||'');
    }

    function rowInfo(inp)
    {
        var el=inp;
        for(var d=0;d<4&&el;d++,el=el.parentElement)
        {
            var t=(el.innerText||'').replace(/\s+/g,' ').trim();
            if(t&&t.length<150&&(optionLetter(t)||/正确|错误/.test(t))) return {el:el,text:t};
        }
        return {el:inp.parentElement,text:((inp.parentElement&&inp.parentElement.innerText)||'').trim()};
    }

    function wantsInput(inp,page,want)
    {
        var t=rowInfo(inp).text;
        if(isJudgeType(page.type))
        {
            var s=t.replace(/\s+/g,'').replace(/^[A-H][.．、:：]?/,'');
            if(want==='对') return s==='对'||s==='正确'||s==='√'||s==='T'||s==='是'||(/正确/.test(s)&&!/不正确/.test(s));
            if(want==='错') return s==='错'||s==='错误'||s==='×'||s==='F'||s==='否'||/错误/.test(s)||/不正确/.test(s);
            return false;
        }
        var letter=optionLetter(t);
        return !!letter&&want.indexOf(letter)>=0;
    }

    function readPage()
    {
        var text=document.body.innerText.replace(/\r/g,'');
        var m=text.match(/(\d+)\s*[、.．]\s*([\u4e00-\u9fa5]{1,8}题)/);
        if(!m) return null;
        var block=text.slice(m.index);
        var cut=block.search(/试卷完成进度|答题卡/);
        if(cut>0) block=block.slice(0,cut);
        block=block.replace(/\s*标记本题\s*/,'\n');
        block=block.replace(/上一题\s*下一题\s*$/,'');
        return {no:+m[1],type:m[2],text:block.trim(),optCount:getInputs().length};
    }

    function isValidPage(p)
    {
        return !!(p&&(p.optCount>=2||/(填空|简答|论述|材料|分析|综合)/.test(p.type)));
    }

    function readProgress()
    {
        var t=document.body.innerText.replace(/\s+/g,'');
        var m=t.match(/已做题数[:：]?(\d+)\/(\d+)/);
        return m?{done:+m[1],total:+m[2]}:null;
    }

    function findBtn(label)
    {
        var all=document.querySelectorAll('button,a,span,div');
        for(var i=0;i<all.length;i++)
        {
            var el=all[i];
            if(el.children.length===0&&el.textContent.trim()===label)
            {
                if(el.getClientRects().length===0) continue;
                var b=el.closest('button,a')||el;
                if(b.disabled||b.getAttribute('aria-disabled')==='true'||/is-disabled/.test(b.className||'')) return null;
                if(b.tagName==='A')
                {
                    var href=b.getAttribute('href')||'';
                    var target=b.getAttribute('target')||'';
                    if((target&&target!=='_self')||b.hasAttribute('download')) return null;
                    if((/^(https?:)?\/\//i.test(href)&&href.indexOf(location.host)<0)||/^(mailto:|tel:)/i.test(href)) return null;
                }
                return b;
            }
        }
        return null;
    }

    function gotoQuestion(n)
    {
        var lis=document.querySelectorAll('li');
        for(var i=0;i<lis.length;i++)
        {
            var el=lis[i];
            if(el.textContent.trim()!==String(n)) continue;
            if(el.getClientRects().length===0) continue;
            el.click();
            return true;
        }
        return false;
    }

    async function waitQuestionNo(n,timeout)
    {
        var t0=Date.now();
        while(Date.now()-t0<timeout)
        {
            await sleep(200);
            var p=readPage();
            if(p&&p.no===n&&isValidPage(p)) return p;
        }
        return null;
    }

    async function waitQuestionChange(oldNo,timeout)
    {
        var t0=Date.now();
        while(Date.now()-t0<timeout)
        {
            await sleep(200);
            var p=readPage();
            if(p&&p.no!==oldNo&&isValidPage(p)) return p;
        }
        return null;
    }

    async function waitNextQuestion(oldNo,timeout)
    {
        var t0=Date.now();
        while(Date.now()-t0<timeout)
        {
            await sleep(200);
            var p=readPage();
            if(!p||p.no===oldNo||!isValidPage(p)) continue;
            if(p.no===oldNo+1) return {ok:true,page:p};
            return {ok:false,skipped:true,page:p};
        }
        return null;
    }

    async function getCurrentPage(timeout)
    {
        var t0=Date.now();
        while(Date.now()-t0<timeout)
        {
            var p=readPage();
            if(isValidPage(p)) return p;
            await sleep(200);
        }
        return readPage();
    }

    async function gotoFirstQuestion()
    {
        var p=await getCurrentPage(2000);
        if(p&&p.no===1) return p;
        if(gotoQuestion(1))
        {
            await sleep(350);
            var dlg=findBtn('确定')||findBtn('确认');
            if(dlg) dlg.click();
            var np=await waitQuestionNo(1,5000);
            if(np) return np;
        }
        var pg=readProgress();
        var lim=(pg&&pg.total?pg.total:60)+2;
        for(var i=0;i<lim;i++)
        {
            p=readPage();
            if(p&&p.no===1) return p;
            var prev=findBtn('上一题');
            if(!prev) break;
            prev.click();
            await waitQuestionChange(p?p.no:0,3000);
        }
        p=await getCurrentPage(1500);
        return p&&p.no===1?p:null;
    }

    async function gotoQuestionByCard(n)
    {
        var cur=readPage();
        if(cur&&cur.no===n) return true;
        if(gotoQuestion(n))
        {
            await sleep(300);
            var dlg=findBtn('确定')||findBtn('确认');
            if(dlg) dlg.click();
            var p=await waitQuestionNo(n,5000);
            if(p) return true;
        }
        cur=readPage();
        var guard=0;
        while(cur&&cur.no!==n&&guard++<80)
        {
            var btn=cur.no<n?findBtn('下一题'):findBtn('上一题');
            if(!btn) break;
            btn.click();
            var np=await waitQuestionChange(cur.no,3500);
            if(!np) break;
            cur=np;
        }
        return !!cur&&cur.no===n;
    }

    async function goNext(page,allowPlaceholder)
    {
        var nx=findBtn('下一题');
        if(!nx) return {status:'last'};
        nx.click();
        var r=await waitNextQuestion(page.no,4000);
        if(r&&r.ok) return {status:'moved',page:r.page};
        if(r&&r.skipped) return {status:'skipped',page:r.page};
        if(!allowPlaceholder) return {status:'blocked'};
        var first=getInputs()[0];
        if(first)
        {
            first.click();
            await sleep(250);
            var b2=findBtn('下一题');
            if(b2) b2.click();
            r=await waitNextQuestion(page.no,4500);
            if(r&&r.ok) return {status:'moved',page:r.page};
            if(r&&r.skipped) return {status:'skipped',page:r.page};
        }
        return {status:'blocked'};
    }

    function checkCurrentAnswer(page,want)
    {
        var inputs=getInputs();
        if(!inputs.length) return {ok:false,msg:'未找到选项控件'};
        var expect=0;
        for(var i=0;i<inputs.length;i++)
        {
            var target=wantsInput(inputs[i],page,want);
            if(target) expect++;
            if(target!==inputs[i].checked)
            {
                var t=rowInfo(inputs[i]).text.replace(/\s+/g,' ').slice(0,16);
                return {ok:false,msg:'选项状态不符：'+(t||i)};
            }
        }
        if(!expect) return {ok:false,msg:'答案不在当前选项里：'+want};
        return {ok:true};
    }

    async function applyAnswer(page)
    {
        var want=answers[page.no];
        if(!want) return {ok:false,msg:'缺少答案'};
        if(!getInputs().length) return {ok:false,msg:'未找到选项控件'};
        if(isJudgeType(page.type)&&want!=='对'&&want!=='错') return {ok:false,msg:'判断题答案应为对/错：'+want};
        var multi=isMultiType(page.type);
        if(!multi&&!isJudgeType(page.type)&&want.length>1) return {ok:false,msg:'单选题收到多个答案：'+want};
        for(var round=0;round<16;round++)
        {
            var inputs=getInputs();
            var wrong=inputs.filter(function(inp){ return wantsInput(inp,page,want)!==inp.checked; });
            if(!wrong.length)
            {
                await sleep(multi?700:450);
                var chk=checkCurrentAnswer(page,want);
                if(chk.ok) return {ok:true};
                inputs=getInputs();
                wrong=inputs.filter(function(inp){ return wantsInput(inp,page,want)!==inp.checked; });
                if(!wrong.length) return {ok:false,msg:chk.msg};
            }
            var target=wrong[0];
            if(!multi)
            {
                var hit=wrong.filter(function(inp){ return wantsInput(inp,page,want); });
                if(hit.length) target=hit[0];
            }
            target.click();
            await sleep(multi?300:200);
        }
        var chk2=checkCurrentAnswer(page,want);
        return chk2.ok?{ok:true}:{ok:false,msg:chk2.msg||'选项没有全部点中'};
    }

    async function verifySavedAnswers(nos,activeMode)
    {
        var sorted=nos.slice().sort(function(a,b){ return a-b; });
        addLog('核对','开始逐题回读保存校验，共 '+sorted.length+' 题');
        for(var i=0;i<sorted.length;i++)
        {
            if(mode!==activeMode)
            {
                addLog('核对','保存校验被停止','warn');
                return {ok:false,stopped:true,msg:'已停止'};
            }
            var n=sorted[i];
            var want=answers[n];
            if(!want) continue;
            render('逐题核对保存：'+n+'/'+sorted[sorted.length-1]);
            var ok=await gotoQuestionByCard(n);
            if(!ok)
            {
                addLog('核对','无法跳回第 '+n+' 题核对','error');
                return {ok:false,msg:'无法跳回第'+n+'题核对'};
            }
            var chk=null,page=null;
            for(var t=0;t<8;t++)
            {
                await sleep(300);
                page=readPage();
                if(!page||page.no!==n) continue;
                chk=checkCurrentAnswer(page,want);
                if(chk.ok) break;
            }
            if(!chk||!chk.ok)
            {
                var failMsg='第'+n+'题核对失败：'+(chk?chk.msg:'页面未加载');
                addLog('核对',failMsg,'error');
                return {ok:false,msg:failMsg};
            }
            addLog('核对','第 '+n+' 题保存校验通过','ok');
        }
        addLog('核对','逐题保存校验通过，共 '+sorted.length+' 题','ok');
        return {ok:true};
    }

    async function waitBtnAny(labels,timeout)
    {
        var t0=Date.now();
        while(Date.now()-t0<timeout)
        {
            for(var i=0;i<labels.length;i++)
            {
                var b=findBtn(labels[i]);
                if(b) return b;
            }
            await sleep(200);
        }
        return null;
    }

    async function submitExam()
    {
        var pg=readProgress();
        if(!pg||pg.done<pg.total)
        {
            addLog('交卷','尚有未完成题目，取消自动交卷','warn');
            render('尚有未完成题目，取消自动交卷');
            return;
        }
        var btn=findBtn('交卷');
        if(!btn)
        {
            addLog('交卷','未找到交卷按钮','error');
            render('未找到交卷按钮');
            return;
        }
        addLog('交卷','开始自动交卷','warn');
        render('正在自动交卷…');
        var rawConfirm=W.confirm;
        W.confirm=function(){ return true; };
        try
        {
            btn.click();
            var ok=await waitBtnAny(['确定','确认','确认交卷','提交'],4000);
            if(!ok)
            {
                addLog('交卷','已点交卷但未找到确认按钮，需要手动确认','warn');
                render('已点交卷但未找到确认按钮，请手动确认');
                return;
            }
            ok.click();
            await sleep(1200);
            var txt=document.body.innerText.replace(/\s+/g,'');
            if(/交卷成功|提交成功|已交卷|查看试卷|成绩/.test(txt))
            {
                addLog('交卷','已自动交卷','ok');
                render('已自动交卷，请查看页面结果');
            }
            else
            {
                addLog('交卷','已点击确认交卷，但未检测到成功提示，请手动确认','warn');
                render('已点击确认交卷，但未检测到成功提示，请手动确认');
            }
        }
        finally
        {
            W.confirm=rawConfirm;
        }
    }

    function savePage(p)
    {
        if(store.items[p.no]&&store.items[p.no].text===p.text) return;
        store.items[p.no]={no:p.no,type:p.type,text:p.text};
        store.ts=Date.now();
        save();
    }

    async function collectAll(activeMode)
    {
        if(!isQuizPath())
        {
            addLog('采集','当前不是答题页，已停止','warn');
            return {ok:false,reason:'当前不是答题页',progress:readProgress()};
        }
        addLog('采集','开始采集整卷'+(activeMode==='ai'?'（AI 一键作答）':'（手动采集并复制）'));
        var page=await gotoFirstQuestion();
        if(!page)
        {
            addLog('采集','未找到第 1 题','error');
            return {ok:false,reason:'未找到第1题',progress:readProgress()};
        }
        while(mode===activeMode&&page)
        {
            savePage(page);
            addLog('采集','采到第 '+page.no+' 题（'+page.type+'）');
            render('采集中：第'+page.no+'题');
            var r=await goNext(page,true);
            if(r.status==='last')
            {
                addLog('采集','已采集到最后一题，采集结束','ok');
                return {ok:true,progress:readProgress()};
            }
            if(r.status==='blocked')
            {
                addLog('采集','第 '+page.no+' 题后无法翻页','error');
                return {ok:false,reason:'第'+page.no+'题后无法翻页',progress:readProgress()};
            }
            if(r.status==='skipped')
            {
                addLog('采集','翻页异常：从第 '+page.no+' 题跳到第 '+r.page.no+' 题','error');
                return {ok:false,reason:'翻页异常：从第'+page.no+'题跳到第'+r.page.no+'题',progress:readProgress()};
            }
            page=r.page;
        }
        addLog('采集','采集被停止','warn');
        return {ok:false,reason:'已停止',progress:readProgress()};
    }

    async function runAnswer(activeMode,allowSubmit)
    {
        if(!isQuizPath())
        {
            addLog('填涂','当前不是答题页，已停止','warn');
            render('当前不是答题页，请先进入章节测试答题页');
            return;
        }
        addLog('填涂','开始自动填涂（'+(activeMode==='ai'?'AI 一键作答':'答案串手动填涂')+'）');
        render('准备自动作答…');
        var page=await gotoFirstQuestion();
        if(!page)
        {
            addLog('填涂','未返回第 1 题，已停止','error');
            render('未返回第1题，已停止');
            return;
        }
        var doneNos=[];
        while(mode===activeMode&&page)
        {
            if(!answers[page.no])
            {
                addLog('填涂','缺少第 '+page.no+' 题答案，已停止','error');
                render('缺少第'+page.no+'题答案，已停止');
                break;
            }
            var res=await applyAnswer(page);
            if(!res.ok)
            {
                addLog('填涂','第 '+page.no+' 题填涂失败：'+res.msg,'error');
                render('第'+page.no+'题：'+res.msg);
                break;
            }
            doneNos.push(page.no);
            addLog('填涂','第 '+page.no+' 题已填并核对选项通过','ok');
            render('第'+page.no+'题已填');
            if(mode!==activeMode) break;
            var r=await goNext(page,false);
            if(r.status==='last')
            {
                render('最后一题已填，正在逐题核对保存…');
                var v=await verifySavedAnswers(doneNos,activeMode);
                if(mode!==activeMode) break;
                if(v.ok)
                {
                    if(allowSubmit&&$('autoSubmit').checked) await submitExam();
                    else render('全部作答完成，已逐题核对保存。请核对后手动点“交卷”');
                }
                else
                {
                    addLog('填涂',v.stopped?'已停止':'保存校验没通过：'+v.msg,'error');
                    render(v.stopped?'已停止':('保存校验没通过：'+v.msg));
                }
                break;
            }
            if(r.status==='blocked')
            {
                addLog('填涂','第 '+page.no+' 题后翻页失败','error');
                render('第'+page.no+'题后翻页失败');
                break;
            }
            if(r.status==='skipped')
            {
                addLog('填涂','翻页异常：第 '+page.no+' 题直接跳到第 '+r.page.no+' 题，已停止','error');
                render('翻页异常：第'+page.no+'题直接跳到了第'+r.page.no+'题，已停止');
                break;
            }
            page=r.page;
        }
    }

    function applyThinking(body,provider,level)
    {
        if(provider==='ark')
        {
            body.thinking={type:level==='off'?'disabled':'enabled'};
        }
        else if(provider==='qwen')
        {
            body.enable_thinking=level!=='off';
            if(level!=='off') body.thinking_budget=level==='low'?1024:(level==='mid'?4096:8192);
        }
        else if(provider==='custom')
        {
            if(level!=='off') body.reasoning_effort=level==='mid'?'medium':level;
        }
    }

    function buildPrompt()
    {
        var nos=Object.keys(store.items).map(Number).sort(function(a,b){ return a-b; });
        var lines=nos.map(function(n){ return store.items[n].text; }).join('\n\n');
        return '下面是同一份试卷的全部题目。请仔细作答，只输出答案串，不要任何解释。格式示例：1A 2B 3错 6ABCD（判断题用 对/错，多选题按字母顺序连写）。\n\n'+lines;
    }

    function postChat(url,key,body)
    {
        return new Promise(function(resolve,reject)
        {
            lastReq=GM_xmlhttpRequest({
                method:'POST',
                url:url,
                headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
                data:JSON.stringify(body),
                timeout:180000,
                onload:function(res)
                {
                    lastReq=null;
                    if(res.status<200||res.status>=300)
                    {
                        var err=new Error('HTTP '+res.status+' '+String(res.responseText||'').slice(0,160));
                        err.status=res.status;
                        reject(err);
                        return;
                    }
                    try
                    {
                        var j=JSON.parse(res.responseText);
                        var msg=j.choices&&j.choices[0]&&j.choices[0].message;
                        var content=msg&&msg.content;
                        if(!content)
                        {
                            reject(new Error(msg&&msg.reasoning_content?'只有思考内容，没有最终答案':'返回中没有答案内容'));
                            return;
                        }
                        resolve(String(content).replace(/```[a-zA-Z]*/g,'').replace(/[`*#]/g,'').trim());
                    }
                    catch(e)
                    {
                        reject(new Error('返回不是 JSON'));
                    }
                },
                onerror:function(){ lastReq=null; reject(new Error('网络请求失败')); },
                ontimeout:function(){ lastReq=null; reject(new Error('请求超时')); },
                onabort:function(){ lastReq=null; reject(new Error('已停止')); }
            });
        });
    }

    async function askAI(c)
    {
        var base={
            model:c.model,
            stream:false,
            messages:[
                {role:'system',content:'你是严谨的答题助手，只输出答案串。'},
                {role:'user',content:buildPrompt()}
            ]
        };
        var body=JSON.parse(JSON.stringify(base));
        applyThinking(body,c.provider,c.effort);
        var url=c.base.replace(/\/+$/,'')+'/chat/completions';
        try
        {
            return await postChat(url,c.key,body);
        }
        catch(e)
        {
            var thinkUsed=body.thinking!==undefined||body.enable_thinking!==undefined||body.reasoning_effort!==undefined;
            if((e.status===400||e.status===422)&&thinkUsed)
            {
                return await postChat(url,c.key,base);
            }
            throw e;
        }
    }

    async function runAI()
    {
        if(mode!=='idle') return;
        if(!isQuizPath())
        {
            addLog('AI','当前不是答题页，未开始','warn');
            render('当前不是答题页，请先进入章节测试答题页');
            return;
        }
        var c=readCfgFromUI();
        if(!c.base||!c.model||!c.key)
        {
            addLog('AI','接口配置不完整（地址、模型或 Key 缺失），未开始','warn');
            $('cfgBox').open=true;
            render('请先在「接口设置」里填好 API 地址、模型和 Key');
            return;
        }
        addLog('AI','点击 AI 一键作答：接口 '+c.provider+'，模型 '+c.model+'，思考强度 '+(c.effort==='off'?'关闭':c.effort));
        mode='ai';
        try
        {
            render('AI 作答：正在采集题目…');
            var cr=await collectAll('ai');
            if(mode!=='ai')
            {
                addLog('AI','流程已停止，未调用模型','warn');
                return;
            }
            if(!cr||!cr.ok)
            {
                var errReason=cr?cr.reason:'未知原因';
                addLog('AI','采集失败：'+errReason,'error');
                render('采集失败：'+errReason);
                return;
            }
            var nos=Object.keys(store.items).map(Number).sort(function(a,b){ return a-b; });
            var total=(cr.progress&&cr.progress.total)?cr.progress.total:nos.length;
            if(!nos.length||nos.length<total)
            {
                addLog('AI','题目没采全（'+nos.length+'/'+total+'），已停止','error');
                render('题目没采全（'+nos.length+'/'+total+'），请手动翻看后重试');
                return;
            }
            addLog('AI','采集完成，共 '+nos.length+' 题，开始请求模型');
            render('AI 思考中（'+(c.effort==='off'?'不思考':c.effort)+'），请稍候…');
            var raw=await askAI(c);
            if(mode!=='ai')
            {
                addLog('AI','请求返回前已停止，忽略模型返回','warn');
                return;
            }
            addLog('AI','模型返回已收到（长度 '+raw.length+'，不记录答案内容）');
            var r=parseAnswers(raw);
            if(!Object.keys(r.map).length)
            {
                addLog('AI','模型返回无法识别（内容不记录）','error');
                render('AI 返回无法识别，共 '+raw.length+' 字符，请检查模型或接口');
                return;
            }
            var miss=nos.filter(function(n){ return !r.map[n]; });
            $('ans').value=nos.map(function(n){ return n+(r.map[n]||'?'); }).join(' ');
            addLog('AI','答案解析完成：识别 '+Object.keys(r.map).length+' 题'+(miss.length?'，缺少第 '+miss.join(',')+' 题':''),miss.length?'warn':'ok');
            if(miss.length)
            {
                render('AI 少给了第 '+miss.join(',')+' 题的答案，请检查');
                return;
            }
            if(c.aimode==='confirm')
            {
                addLog('AI','已填入答案框，等待用户确认后手动点「用答案串自动填涂」','ok');
                render('AI 已把答案填入答案框，请核对后点「用答案串自动填涂」');
                return;
            }
            answers=r.map;
            await runAnswer('ai',c.aimode==='auto');
            addLog('AI','AI 一键作答流程结束','ok');
        }
        catch(e)
        {
            if(e.message!=='已停止')
            {
                addLog('AI','AI 出错：'+e.message,'error');
                render('AI 出错：'+e.message);
            }
            else addLog('AI','AI 请求已停止','warn');
        }
        finally
        {
            if(mode==='ai') mode='idle';
        }
    }

    function toHalf(s)
    {
        return s.replace(/[Ａ-Ｚａ-ｚ０-９]/g,function(ch){ return String.fromCharCode(ch.charCodeAt(0)-65248); });
    }

    function normAns(v)
    {
        v=v.toUpperCase();
        if(/^(T|对|正确|√)$/.test(v)) return '对';
        if(/^(F|错|错误|×)$/.test(v)) return '错';
        return v;
    }

    function parseAnswers(s)
    {
        s=toHalf(s||'').toUpperCase().replace(/[`*#]/g,'');
        s=s.replace(/(\d+)\s*[:：.．\-、]?\s*([A-H](?:\s*[,，、/]\s*[A-H])+)(?![\w\u4e00-\u9fa5])/g,function(m,n,letters){ return n+letters.replace(/[^A-H]/g,''); });
        s=s.replace(/(\d+)\s*[.．:：、\-]\s*(?=[A-H对错正确误√×TF])/g,'$1');
        var map={},bad=[];
        var tokens=s.split(/[\s,;，；、|]+/);
        for(var i=0;i<tokens.length;i++)
        {
            var item=tokens[i];
            if(!item) continue;
            item=item.replace(/^(答案|答)[:：]?/,'');
            var rg=item.match(/^(\d+)[-~—](\d+)$/);
            if(rg)
            {
                var next=tokens[i+1]&&tokens[i+1].match(/^([A-H]+|对|错|正确|错误|√|×|T|F)$/);
                if(next)
                {
                    for(var n=+rg[1];n<=+rg[2];n++) map[n]=normAns(next[1]);
                    i++;
                    continue;
                }
            }
            var m=item.match(/^(\d+)[:：.．\-]?([A-H]+|对|错|正确|错误|√|×|T|F)$/);
            if(m) map[+m[1]]=normAns(m[2]);
            else bad.push(item);
        }
        function fillMissing()
        {
            var re=/(\d+)\s*[:：.．\-、]?\s*([A-H]{1,8}|对|错|正确|错误|√|×|T|F)(?![\w\u4e00-\u9fa5])/g;
            var mm;
            while((mm=re.exec(s)))
            {
                if(!map[+mm[1]]) map[+mm[1]]=normAns(mm[2]);
            }
        }
        if(!Object.keys(map).length)
        {
            fillMissing();
            if(Object.keys(map).length) bad=[];
        }
        else fillMissing();
        return {map:map,bad:bad};
    }

    function buildText()
    {
        var nos=Object.keys(store.items).map(Number).sort(function(a,b){ return a-b; });
        return nos.map(function(n){ return '【第'+n+'题】\n'+store.items[n].text; }).join('\n\n');
    }

    function renderLogList()
    {
        try
        {
            var list=root.getElementById('logList');
            var cnt=root.getElementById('logCount');
            if(!list) return;
            var arr=readLogs();
            if(cnt) cnt.textContent='共 '+arr.length+' 条';
            list.textContent='';
            if(!arr.length)
            {
                var empty=document.createElement('div');
                empty.className='lw-empty';
                empty.textContent='暂无日志';
                list.appendChild(empty);
                return;
            }
            arr.slice().reverse().forEach(function(e)
            {
                var row=document.createElement('div');
                row.className='logitem '+(e.level||'info');
                var t=document.createElement('div');
                t.className='logtime';
                t.textContent=timeStr(e.ts);
                var tag=document.createElement('div');
                tag.className='logtag';
                tag.textContent=e.tag||'操作';
                var msg=document.createElement('div');
                msg.className='logmsg';
                msg.textContent=e.msg||'';
                row.appendChild(t);
                row.appendChild(tag);
                row.appendChild(msg);
                list.appendChild(row);
            });
        }
        catch(e){}
    }

    function openLogWindow()
    {
        var w=root.getElementById('logWin');
        if(!w) return;
        w.classList.remove('hidden');
        w.classList.remove('collapsed');
        var tg=root.getElementById('lwToggle');
        if(tg){ tg.textContent='－'; tg.title='折叠'; }
        renderLogList();
    }

    async function fetchText(url,timeout)
    {
        if(typeof fetch!=='function') throw new Error('浏览器不支持 fetch');
        var ctrl=typeof AbortController!=='undefined'?new AbortController():null;
        var timer=null;
        try
        {
            var opt={method:'GET',cache:'no-store'};
            if(ctrl) opt.signal=ctrl.signal;
            var req=fetch(url,opt);
            var res=req;
            if(ctrl)
            {
                var stop=new Promise(function(resolve,reject)
                {
                    timer=setTimeout(function()
                    {
                        try{ ctrl.abort(); }catch(e){}
                        reject(new Error('请求超时'));
                    },timeout||12000);
                });
                res=await Promise.race([req,stop]);
            }
            else res=await req;
            if(!res.ok) throw new Error('HTTP '+res.status);
            return await res.text();
        }
        finally
        {
            if(timer) clearTimeout(timer);
        }
    }

    function parseVersionMeta(text)
    {
        var meta={version:'',name:'',grants:[],connects:[]};
        var lines=String(text||'').split(/\r?\n/);
        for(var i=0;i<Math.min(lines.length,80);i++)
        {
            var m=lines[i].match(/^\s*\/\/\s*@(\w+)\s+(.*)$/);
            if(!m) continue;
            var k=m[1];
            var v=m[2].trim();
            if(k==='version') meta.version=v;
            else if(k==='name') meta.name=v;
            else if(k==='grant') meta.grants.push(v);
            else if(k==='connect') meta.connects.push(v);
        }
        return meta;
    }

    function verParts(v)
    {
        return String(v||'0').split('.').map(function(n){ return parseInt(n,10)||0; });
    }

    function decodeBase64Utf8(b64)
    {
        var bin=atob(String(b64||'').replace(/\s+/g,''));
        var enc='';
        for(var i=0;i<bin.length;i++) enc+='%'+('00'+bin.charCodeAt(i).toString(16)).slice(-2);
        try{ return decodeURIComponent(enc); }catch(e){ return bin; }
    }

    async function fetchLatestMetaFromGitHub()
    {
        var txt=await fetchText(UPDATE_API+'&t='+Date.now(),12000);
        var j=JSON.parse(txt);
        if(!j||j.type!=='file'||j.encoding!=='base64'||!j.content) throw new Error('GitHub API 返回格式异常');
        var meta=parseVersionMeta(decodeBase64Utf8(j.content));
        if(!meta.version) throw new Error('GitHub 最新脚本未读到版本号');
        meta.source='GitHub API（已绕开 jsDelivr 缓存）';
        return meta;
    }

    async function fetchLatestMetaFromMirrors()
    {
        var tasks=UPDATE_MIRRORS.map(async function(url)
        {
            try
            {
                var text=await fetchText(url+'?t='+Date.now(),12000);
                var meta=parseVersionMeta(text);
                if(!meta.version) throw new Error('未读到版本号');
                meta.source='jsDelivr 镜像 '+url.split('/')[2];
                return meta;
            }
            catch(e){ return null; }
        });
        var metas=await Promise.all(tasks);
        var best=null;
        metas.forEach(function(meta)
        {
            if(meta&&(!best||isNewerVersion(meta.version,best.version))) best=meta;
        });
        if(!best) throw new Error('所有 jsDelivr 镜像均不可用');
        return best;
    }

    function isNewerVersion(a,b)
    {
        var x=verParts(a),y=verParts(b);
        var n=Math.max(x.length,y.length);
        for(var i=0;i<n;i++)
        {
            if((x[i]||0)>(y[i]||0)) return true;
            if((x[i]||0)<(y[i]||0)) return false;
        }
        return false;
    }

    function renderPrep(items)
    {
        var box=root.getElementById('prepResult');
        if(!box) return;
        box.textContent='';
        if(!items.length) return;
        items.forEach(function(it)
        {
            var d=document.createElement('div');
            d.className='prep-line '+(it.level||'info');
            var mark=it.level==='ok'?'✓ ':it.level==='warn'?'⚠ ':it.level==='error'?'✗ ':'• ';
            d.textContent=mark+it.msg;
            box.appendChild(d);
        });
    }

    function hostAllowed(host)
    {
        if(!host) return false;
        host=host.toLowerCase();
        return LOCAL_CONNECTS.some(function(c)
        {
            c=String(c||'').toLowerCase();
            if(!c||c==='*') return false;
            if(c.indexOf('*.')===0)
            {
                var suffix=c.slice(1);
                return host.slice(-suffix.length)===suffix||host===c.slice(2);
            }
            return host===c||host.slice(-(c.length+1))==='.'+c;
        });
    }

    function diagPageType()
    {
        if(isQuizPath()) return '答题页';
        var p=location.pathname||'/';
        if(p==='/'||p==='') return '首页';
        if(/\/plan(\/|$)/.test(p)) return '课程详情页';
        if(/\/exam(\/|$)/.test(p)) return '考试列表页';
        return '其他页面';
    }

    function diagMaskHost(host)
    {
        host=String(host||'').toLowerCase();
        if(!host) return '未填';
        if(host==='ark.cn-beijing.volces.com'||host==='api.deepseek.com'||host==='dashscope.aliyuncs.com') return host;
        var parts=host.split('.');
        if(parts.length>=2) return '***.'+parts.slice(-2).join('.');
        return '***';
    }

    function diagPageHints()
    {
        var txt=document.body?document.body.innerText:'';
        var flags=[];
        if(/请先登录|登录失效|未登录|请登录/.test(txt)) flags.push('可能出现登录提示');
        if(/加载中|正在加载/.test(txt)) flags.push('页面可能仍在加载');
        if(/网络异常|系统繁忙|服务器错误|请求失败/.test(txt)) flags.push('页面出现错误提示');
        if(/无权限|未开放|禁止访问/.test(txt)) flags.push('可能出现权限/未开放提示');
        if(/考试结束|已交卷|成绩/.test(txt)) flags.push('可能出现交卷/成绩提示');
        return flags.length?flags.join('、'):'未发现常见异常提示';
    }

    function diagHasModal()
    {
        var els=document.querySelectorAll('.el-message-box__wrapper,.el-dialog__wrapper,.ant-modal-wrap,[role=dialog]');
        for(var i=0;i<els.length;i++)
        {
            if(els[i].offsetParent!==null||els[i].getClientRects().length>0) return true;
        }
        return false;
    }

    function diagLastLog(level)
    {
        var arr=readLogs();
        for(var i=arr.length-1;i>=0;i--)
        {
            if(arr[i].level===level)
            {
                var line='['+(arr[i].tag||'操作')+'] '+arr[i].msg;
                return line.length>400?line.slice(0,400)+'…':line;
            }
        }
        return '无';
    }

    function buildDiagnosisReport()
    {
        var issues=[];
        var lines=[];
        var gi=(typeof GM_info!=='undefined'&&GM_info)?GM_info:null;
        var script=gi&&gi.script?gi.script:null;
        var actualGrants=script&&Array.isArray(script.grant)?script.grant:LOCAL_GRANTS;
        var missingGrants=LOCAL_GRANTS.filter(function(g){ return actualGrants.indexOf(g)<0; });
        var baseEl=root.getElementById('base');
        var modelEl=root.getElementById('model');
        var keyEl=root.getElementById('key');
        var providerEl=root.getElementById('provider');
        var effortEl=root.getElementById('effort');
        var autoEl=root.getElementById('autoSubmit');
        var base=baseEl?baseEl.value.trim():cfg.base;
        var model=modelEl?modelEl.value.trim():cfg.model;
        var key=keyEl?keyEl.value.trim():cfg.key;
        var provider=providerEl?providerEl.value:cfg.provider;
        var effort=effortEl?effortEl.value:cfg.effort;
        var checkedMode=root.querySelector('input[name=aimode]:checked');
        var aimode=checkedMode?checkedMode.value:(cfg.aimode||'direct');
        var host='';
        var protocol='';
        var httpsWarn='';
        try
        {
            var u=new URL(base);
            host=u.hostname;
            protocol=u.protocol.replace(':','')||'未知';
            if(u.protocol!=='https:'&&!/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname)) httpsWarn='非 HTTPS 接口（仅警告，不阻止保存）';
        }
        catch(e){}
        lines.push('【在浙学答题助手 v'+VER+' 诊断报告】');
        lines.push('生成时间：'+timeStr(Date.now()));
        lines.push('脚本版本：'+((script&&script.version)||VER));
        lines.push('脚本管理器：'+((gi&&((gi.scriptHandler||'')+(gi.version?' '+gi.version:'')))||'未知'));
        lines.push('页面类型：'+diagPageType());
        lines.push('页面路径：'+String(location.pathname||'/').replace(/\/singleQuestion\/do\/[^\/?#]+/,'/singleQuestion/do/***'));
        lines.push('页面就绪状态：'+(document.readyState||'未知'));
        lines.push('答题页路径：'+(isQuizPath()?'是':'否'));
        var page=null;
        var pageValid=false;
        try{ page=readPage(); pageValid=isValidPage(page); }catch(e){}
        if(!isQuizPath()) lines.push('题目识别：当前不是答题页，未检查');
        else if(pageValid) lines.push('题目识别：第 '+page.no+' 题（'+page.type+'），选项控件 '+page.optCount+' 个');
        else if(page) lines.push('题目识别：识别到第 '+page.no+' 题（'+page.type+'），但有效选项控件只有 '+page.optCount+' 个');
        else lines.push('题目识别：未匹配到题号（可能未加载完或页面结构变化）');
        var pg=null;
        try{ pg=readProgress(); }catch(e){}
        lines.push('答题进度：'+(pg?(pg.done+'/'+pg.total):'未读到'));
        lines.push('可选输入控件数：'+getInputs().length);
        var btnNames=['上一题','下一题','交卷','确定','确认'];
        lines.push('按钮识别：'+btnNames.map(function(n){ return n+(findBtn(n)?'✓':'✗'); }).join(' '));
        var modal=diagHasModal();
        lines.push('页面弹窗：'+(modal?'检测到疑似弹窗':'未检测到'));
        lines.push('页面异常特征：'+diagPageHints());
        var provLabel=(typeof provLabels!=='undefined'&&provLabels[provider])?provLabels[provider]:(provider||'未知');
        if(provider==='custom'&&/aliyuncs\.com/i.test(base)) provLabel='阿里云百炼';
        lines.push('接口服务商：'+provLabel);
        lines.push('接口地址：'+(host?(diagMaskHost(host)+'（'+protocol+'）'):(base?'无法解析':'未填')));
        lines.push('接口白名单：'+(host?(hostAllowed(host)?'允许（在 @connect 清单）':'未在 @connect 清单'):'未检查'));
        if(httpsWarn) lines.push('HTTPS 检查：'+httpsWarn);
        lines.push('接口模型：'+(model||'未填'));
        lines.push('API Key：'+(key?'已填（不显示内容）':'未填'));
        lines.push('思考强度：'+(effort||'未知'));
        lines.push('作答模式：'+(aimode==='confirm'?'先只出答案，确认后再填':aimode==='auto'?'填完后按自动交卷勾选决定':'直接填完（默认不交卷）'));
        lines.push('自动交卷：'+(autoEl&&autoEl.checked?'已勾选（危险）':'关闭'));
        lines.push('本地配置存储：'+(HAS_GM_STORE?'篡改猴专用存储（加密混淆）':'回退浏览器 localStorage（加密混淆）'));
        lines.push('权限：GM_xmlhttpRequest'+(typeof GM_xmlhttpRequest==='function'?'✓':'✗')+' GM_setClipboard'+(typeof GM_setClipboard==='function'?'✓':'✗')+' GM_getValue'+(typeof GM_getValue==='function'?'✓':'✗')+' GM_setValue'+(typeof GM_setValue==='function'?'✓':'✗')+' unsafeWindow'+(typeof unsafeWindow!=='undefined'?'✓':'✗'));
        lines.push('声明权限缺失：'+(missingGrants.length?missingGrants.join('、'):'无'));
        lines.push('最近错误：'+diagLastLog('error'));
        lines.push('最近警告：'+diagLastLog('warn'));
        if(!isQuizPath()&&!isValidPage(page)) issues.push('当前不是答题页，无法判断题目识别和翻页按钮（正常）');
        if(isQuizPath()&&!pageValid) issues.push('答题页未识别到完整题目：先确认页面已加载完；若仍失败可能是平台改版');
        if(isQuizPath()&&pg&&pg.total>0&&pg.done>=pg.total) issues.push('进度显示已做完全部题目，确认是否已经交卷');
        if(modal) issues.push('检测到页面弹窗，建议先关闭弹窗再操作');
        if(!base||!model||!key) issues.push('接口配置未填完整：地址、模型、Key 缺必填项');
        if(host&&!hostAllowed(host)) issues.push('接口域名不在 @connect 清单，首次请求可能弹篡改猴确认');
        if(httpsWarn) issues.push('接口地址不是 HTTPS，API Key 可能明文传输；建议改用 HTTPS 接口');
        if(!/^https:\/\//i.test(base||'')&&base&&!httpsWarn) issues.push('接口地址不是 HTTPS（本机地址不受影响）');
        if(autoEl&&autoEl.checked) issues.push('自动交卷已勾选，考试时建议关闭');
        if(missingGrants.length) issues.push('脚本声明权限缺失：'+missingGrants.join('、')+'，请重新安装完整版本');
        if(!HAS_GM_STORE) issues.push('GM_getValue/GM_setValue 不可用，配置暂存于 localStorage');
        if(diagPageHints()!=='未发现常见异常提示') issues.push('页面文字特征：'+diagPageHints());
        lines.push('');
        lines.push('自动判断：');
        lines.push(issues.length?issues.map(function(s){ return '- '+s; }).join('\n'):'- 未发现明显异常（仍建议考前实际做一次完整流程）');
        lines.push('说明：本报告为本地静态检查，不含 API Key、题目正文和答案；未自动上传任何内容。');
        return lines.join('\n');
    }

    async function runPreCheck()
    {
        if(prepBusy) return;
        prepBusy=true;
        var btn=root.getElementById('prepCheck');
        if(btn){ btn.disabled=true; btn.textContent='检测中…'; }
        renderPrep([{level:'info',msg:'正在检测，请稍候…（不会打开任何页面）'}]);
        var items=[];
        var hasError=false;
        function push(level,msg){ items.push({level:level,msg:msg}); if(level==='error') hasError=true; }
        try
        {
            var p=readPage();
            if(isValidPage(p))
            {
                var pg=readProgress();
                push('ok','答题页已识别：第 '+p.no+' 题'+(pg?'（进度 '+pg.done+'/'+pg.total+'）':''));
            }
            else if(isQuizPath()) push('warn','当前是答题页路径，但未识别到完整题目，请确认试卷已加载完成');
            else push('info','当前不是答题页；首页/课程详情/考试列表也可做考前检测，进入答题页后会再校验题目识别');
            var gi=(typeof GM_info!=='undefined'&&GM_info&&GM_info.script)?GM_info.script:null;
            var curVer=gi&&gi.version?gi.version:VER;
            push('ok','当前脚本：'+((gi&&gi.name)||'在浙学答题助手')+' v'+curVer);
            var actualGrants=gi&&Array.isArray(gi.grant)?gi.grant:LOCAL_GRANTS;
            var missing=LOCAL_GRANTS.filter(function(g){ return actualGrants.indexOf(g)<0; });
            if(missing.length) push('error','脚本声明的权限中缺少：'+missing.join('、'));
            if(typeof GM_xmlhttpRequest!=='function') push('error','GM_xmlhttpRequest 不可用（接口请求会失败）');
            if(typeof GM_setClipboard!=='function') push('warn','GM_setClipboard 不可用（复制将尝试页面内备用方式）');
            if(typeof GM_getValue!=='function'||typeof GM_setValue!=='function') push('warn','GM_getValue/GM_setValue 不可用（配置将回退浏览器 localStorage）');
            if(typeof GM_xmlhttpRequest==='function'&&typeof GM_setClipboard==='function'&&typeof GM_getValue==='function'&&typeof GM_setValue==='function') push('ok','当前权限可用：GM_xmlhttpRequest + GM_setClipboard + GM_getValue/GM_setValue');
            push('ok','日志悬浮窗与考前检测均在当前页内；更新源检查走普通 fetch（GitHub API + 镜像兜底），不触发篡改猴跨域确认');
            var base=root.getElementById('base').value.trim();
            var model=root.getElementById('model').value.trim();
            var key=root.getElementById('key').value.trim();
            if(base&&model&&key)
            {
                push('ok','接口配置已填完整（不显示 Key，也不发测试请求）');
                try
                {
                    var u=new URL(base);
                    var host=u.hostname;
                    if(hostAllowed(host)) push('ok','接口域名已在 @connect 清单：'+diagMaskHost(host));
                    else push('warn','接口域名 '+diagMaskHost(host)+' 不在 @connect 清单，首次请求可能弹篡改猴确认；建议用内置接口，或在篡改猴给本脚本「总是允许全部域名」');
                    if(u.protocol!=='https:'&&!/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(host)) push('warn','接口地址不是 HTTPS，API Key 可能明文传输；建议改用 HTTPS 接口（仅警告，不阻止保存）');
                }
                catch(e){ push('warn','接口地址格式无法解析'); }
            }
            else push('warn','接口配置未填完整：地址、模型、Key 缺必填项（只用采集/手动填涂可忽略）');
            if(root.getElementById('autoSubmit').checked) push('warn','自动交卷已勾选（危险！考试时建议关闭）');
            else push('ok','自动交卷默认关闭');
            push('info','脚本无法读取篡改猴管理面板里的待确认提示；考前请自己到篡改猴确认一次（本检测不会跳转）');
            try
            {
                var meta=null;
                try{ meta=await fetchLatestMetaFromGitHub(); }
                catch(ghErr)
                {
                    try{ meta=await fetchLatestMetaFromMirrors(); }
                    catch(mirErr){ throw new Error('GitHub API 与 jsDelivr 镜像均失败：'+ghErr.message+'；'+mirErr.message); }
                }
                var metaSource=meta.source?'（'+meta.source+'）':'';
                if(meta.version&&isNewerVersion(meta.version,curVer)) push('warn','GitHub 最新版为 v'+meta.version+metaSource+'，当前为 v'+curVer+'；更新前先确认权限，考试中不要更新');
                else if(meta.version&&meta.version===curVer) push('ok','GitHub 最新版与当前一致（v'+meta.version+'，'+meta.source+'）');
                else if(meta.version) push('info','更新源显示 v'+meta.version+metaSource+'，当前为 v'+curVer+'；已按当前版本检查权限');
                var newGrants=meta.grants.filter(function(g){ return actualGrants.indexOf(g)<0; });
                var localConnects=gi&&Array.isArray(gi.connect)?gi.connect:LOCAL_CONNECTS;
                var newConnects=meta.connects.filter(function(c){ return localConnects.indexOf(c)<0; });
                if(newGrants.length) push('warn','GitHub 最新版新增权限：'+newGrants.join('、')+'，可能触发篡改猴确认，考前先手动确认');
                else push('ok','GitHub 最新版没有新增 @grant 权限');
                if(newConnects.length) push('warn','GitHub 最新版新增 @connect：'+newConnects.join('、')+'，可能触发篡改猴确认');
                else push('ok','网络权限清单无新增需要确认的项');
            }
            catch(e)
            {
                push('warn','无法检查 GitHub 最新版权限（'+e.message+'），请考前手动检查篡改猴');
            }
            renderPrep(items);
            var summary=hasError?'发现未就绪项，请看考前准备结果':'考前检测完成，请看考前准备结果';
            addLog('考前','一键检测完成：'+items.map(function(it){ return (it.level==='ok'?'✓':it.level==='warn'?'⚠':it.level==='error'?'✗':'•')+it.msg; }).join('；'),hasError?'error':'ok');
            render(summary);
        }
        catch(e)
        {
            push('error','检测出错：'+e.message);
            renderPrep(items);
            addLog('考前','检测出错：'+e.message,'error');
            render('考前检测出错：'+e.message);
        }
        finally
        {
            prepBusy=false;
            if(btn){ btn.disabled=false; btn.textContent='一键检测考前状态'; }
        }
    }

    var host=document.createElement('div');
    host.style.cssText='position:fixed;top:12px;right:12px;z-index:2147483647;';
    document.documentElement.appendChild(host);
    var root=host.attachShadow({mode:'open'});
    root.innerHTML='<style>'
        +'.panel{width:282px;max-height:88vh;overflow:hidden;display:flex;flex-direction:column;border-radius:10px;background:#1f2430;color:#eee;font:13px/1.5 sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.4);}'
        +'.panel.collapsed{width:auto;}'
        +'.head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 10px;background:#2a3140;border-radius:10px 10px 0 0;cursor:move;user-select:none;touch-action:none;}'
        +'.panel.collapsed .head{border-radius:10px;}'
        +'.head b{font-size:13px;white-space:nowrap;}'
        +'.body{padding:10px;overflow:auto;max-height:calc(88vh - 36px);}'
        +'.panel.collapsed .body{display:none;}'
        +'button{width:100%;margin:4px 0;padding:6px 8px;border:0;border-radius:6px;background:#3b82f6;color:#fff;cursor:pointer;font-size:12px;}'
        +'button:hover{filter:brightness(1.08);}'
        +'button:disabled{opacity:.55;cursor:not-allowed;}'
        +'.head button{width:auto;margin:0;padding:1px 7px;font-size:12px;line-height:1.5;background:#475569;}'
        +'button.gray{background:#475569;}'
        +'button.green{background:#16a34a;}'
        +'button.main{width:100%;margin:2px 0 8px;padding:10px;font-size:14px;font-weight:700;letter-spacing:.3px;box-shadow:0 2px 0 #0f6b33;}'
        +'#status{margin:0 0 8px;padding:7px 8px;border-radius:6px;background:#161b24;color:#cfe4ff;white-space:pre-line;max-height:118px;overflow:auto;font-size:12px;}'
        +'details.box{border:1px solid #3a4152;border-radius:6px;margin:5px 0;padding:0 8px;background:#252b38;}'
        +'details.box>summary{cursor:pointer;list-style:none;padding:6px 0;font-size:12px;color:#dbe4f0;outline:none;}'
        +'details.box>summary::-webkit-details-marker{display:none;}'
        +'details.box>summary:before{content:"▸ ";color:#8fa3bd;}'
        +'details.box[open]>summary:before{content:"▾ ";}'
        +'.sec{padding:2px 0 8px;border-top:1px dashed #3a4152;}'
        +'.summary{display:block;color:#8fa3bd;font-size:11px;margin-top:2px;}'
        +'.ok{color:#86efac;}'
        +'.warn{color:#fbbf24;}'
        +'.hint{color:#9aa4b2;font-size:11px;margin:4px 0 2px;}'
        +'.subtitle{font-size:11px;color:#9aa4b2;margin:6px 0 2px;font-weight:600;}'
        +'input[type=text],input[type=password],select{width:100%;box-sizing:border-box;margin:3px 0 5px;border:0;border-radius:4px;padding:5px 6px;font-size:12px;color:#111;background:#fff;}'
        +'textarea{width:100%;height:48px;box-sizing:border-box;margin:3px 0;border:0;border-radius:5px;padding:5px;font:12px monospace;}'
        +'label{display:flex;align-items:flex-start;gap:5px;margin:3px 0;color:#ddd;cursor:pointer;font-size:12px;}'
        +'label.danger{color:#fca5a5;}'
        +'label.plain{color:#ddd;}'
        +'.row{display:flex;align-items:center;gap:6px;margin:3px 0 5px;}'
        +'.row span{font-size:12px;color:#9aa4b2;white-space:nowrap;}'
        +'.row select{flex:1;margin:0;}'
        +'.grid2{display:flex;gap:6px;}'
        +'.grid2 button{flex:1;min-width:0;}'
        +'.logbtn{background:#334155;margin-top:2px;}'
        +'.prep-line{margin:3px 0;font-size:11px;line-height:1.45;white-space:pre-wrap;word-break:break-word;color:#cbd5e1;}'
        +'.prep-line.ok{color:#86efac;}'
        +'.prep-line.warn{color:#fbbf24;}'
        +'.prep-line.error{color:#fca5a5;}'
        +'#prepResult{margin-top:4px;}'
        +'#prepCheck{background:#0f766e;}'
        +'.hidden{display:none !important;}'
        +'.notice{margin:0 0 8px;padding:8px;border:1px solid #f59e0b;border-radius:6px;background:#3a2f12;color:#fde68a;font-size:11px;line-height:1.55;}'
        +'.notice b{display:block;margin-bottom:4px;color:#fcd34d;font-size:12px;}'
        +'.notice-text{white-space:pre-line;}'
        +'.notice button{margin-top:6px;background:#16a34a;}'
        +'.diagbox{margin:5px 0 0;padding:6px;max-height:170px;overflow:auto;border-radius:5px;background:#111827;color:#cbd5e1;font:11px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-word;}'
        +'.logwin{position:fixed;right:310px;top:12px;width:460px;max-width:calc(100vw - 24px);max-height:70vh;display:flex;flex-direction:column;border-radius:10px;background:#0f141c;color:#dbe4f0;font:12px/1.5 sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.5);border:1px solid #334155;z-index:2147483646;}'
        +'.logwin.hidden{display:none;}'
        +'.logwin.collapsed{width:230px;}'
        +'.logwin.collapsed .lw-body{display:none;}'
        +'.lw-head{display:flex;align-items:center;gap:8px;padding:7px 10px;background:#1b2230;border-radius:10px 10px 0 0;cursor:move;user-select:none;touch-action:none;}'
        +'.logwin.collapsed .lw-head{border-radius:10px;}'
        +'.lw-head b{font-size:13px;white-space:nowrap;}'
        +'#logCount{color:#94a3b8;font-size:11px;margin-right:auto;white-space:nowrap;}'
        +'.lw-head button{width:auto;margin:0;padding:1px 7px;font-size:12px;line-height:1.5;background:#475569;}'
        +'.lw-body{padding:8px;display:flex;flex-direction:column;min-height:0;}'
        +'.lw-actions{display:flex;gap:6px;margin:0 0 6px;}'
        +'.lw-actions button{width:auto;flex:1;margin:0;padding:5px 6px;background:#334155;}'
        +'#logList{overflow:auto;max-height:calc(70vh - 92px);}'
        +'.logitem{display:grid;grid-template-columns:123px 42px 1fr;gap:6px;padding:5px 0;border-bottom:1px solid #1e293b;align-items:start;}'
        +'.logtime{color:#94a3b8;font:11px/1.6 ui-monospace,Consolas,monospace;white-space:nowrap;}'
        +'.logtag{display:inline-block;padding:1px 5px;border-radius:99px;background:#273449;color:#93c5fd;font-size:11px;text-align:center;}'
        +'.logmsg{color:#cbd5e1;white-space:pre-wrap;word-break:break-word;}'
        +'.logitem.ok .logmsg{color:#86efac;} .logitem.warn .logmsg{color:#fcd34d;} .logitem.error .logmsg{color:#fca5a5;}'
        +'.lw-empty{padding:30px 0;text-align:center;color:#64748b;}'
        +'</style>'
        +'<div id="panel" class="panel"><div class="head" id="head"><b>在浙学答题助手 '+VER+'</b><button id="toggle" title="折叠">－</button></div>'
        +'<div class="body">'
        +'<div id="noticeBox" class="notice hidden"><b>使用前须知（首次必读）</b><div id="noticeText" class="notice-text">1. 本脚本仅在本机浏览器运行，不上传你的 API Key；Key 会加密混淆后保存在本机专用存储中，但浏览器端无法做到绝对安全。\n2. 请使用自己单独申请的、低额度的 API Key，只放少量余额或设置消费限额；不要填大额主账号 Key，不要共用或借给他人。\n3. 题目内容会发送到你填写的模型接口，请确认接口来源可信。\n4. 自动交卷默认关闭；开启后会自动提交且不可逆，请谨慎勾选。\n5. 使用本脚本产生平台账号、考试规则或学术诚信风险由使用者自行承担；考试前先点「一键检测考前状态」，考试中不要更新脚本。</div><button id="noticeOk" class="green">我已了解</button></div>'
        +'<button id="ai" class="green main">AI 一键作答（自动填完·默认不交卷）</button>'
        +'<div id="status">就绪，直接点上面的「AI 一键作答」</div>'
        +'<details id="cfgBox" class="box"><summary>接口设置 <span id="cfgSummary" class="summary"></span></summary><div class="sec">'
        +'<select id="provider"></select>'
        +'<input type="text" id="base" placeholder="API 地址（OpenAI 兼容）">'
        +'<input type="text" id="model" placeholder="模型 / 接入点 ID">'
        +'<input type="password" id="key" placeholder="API Key">'
        +'<div class="row"><span>思考强度</span><select id="effort"><option value="off">关闭</option><option value="low">低</option><option value="mid">中</option><option value="high">高</option></select></div>'
        +'<div class="hint">只存本机专用存储并加密混淆，平时不用动；换 Key 或模型时才改。</div>'
        +'<button id="saveCfg" class="gray">保存接口设置</button>'
        +'<div class="grid2"><button id="clearKey" class="gray">清除 API Key</button><button id="clearCfg" class="gray">清除本地配置</button></div>'
        +'<button id="clearLogs2" class="gray">清空日志</button>'
        +'</div></details>'
        +'<details id="prepBox" class="box"><summary>考前准备（一键检测）</summary><div class="sec">'
        +'<button id="prepCheck" class="gray">一键检测考前状态</button>'
        +'<div class="hint">只做本地和权限检查，不打开任何页面；考前先点一次。</div>'
        +'<div id="prepResult"></div>'
        +'</div></details>'
        +'<details id="diagBox" class="box"><summary>问题诊断（脱敏）</summary><div class="sec">'
        +'<button id="diagCopy" class="gray">生成并复制诊断信息</button>'
        +'<button id="diagDownload" class="gray">下载诊断文件</button>'
        +'<div class="hint">自动检查页面、题目识别、按钮、接口配置、权限和最近错误；不含 Key、题目和答案。</div>'
        +'<pre id="diagResult" class="diagbox hidden"></pre>'
        +'</div></details>'
        +'<details id="advBox" class="box"><summary>高级 / 手动操作</summary><div class="sec">'
        +'<div class="subtitle">AI 出答案后</div>'
        +'<label class="plain"><input type="radio" name="aimode" value="direct"> 直接填完（默认，不交卷）</label>'
        +'<label class="plain"><input type="radio" name="aimode" value="confirm"> 先只出答案，确认后再填</label>'
        +'<label class="plain"><input type="radio" name="aimode" value="auto"> 填完并按下方“自动交卷”勾选决定</label>'
        +'<div class="subtitle">手动流程</div>'
        +'<button id="collect" class="gray">采集整卷并复制题目</button>'
        +'<textarea id="ans" placeholder="答案串，如：1A 2B 3错 6ABCD"></textarea>'
        +'<button id="fill">用答案串自动填涂</button>'
        +'<div class="grid2"><button id="stop" class="gray">停止当前任务</button><button id="clear" class="gray">清空采集</button></div>'
        +'<label class="danger"><input type="checkbox" id="autoSubmit"> ⚠ 作答完成后自动交卷（默认关，危险）</label>'
        +'</div></details>'
        +'<button id="openLog" class="gray logbtn">查看日志悬浮窗（0）</button>'
        +'</div></div>'
        +'<div id="logWin" class="logwin hidden"><div class="lw-head" id="lwHead"><b>运行日志</b><span id="logCount">共 0 条</span><button id="lwToggle" title="折叠">－</button><button id="lwClose" title="关闭">×</button></div>'
        +'<div class="lw-body" id="lwBody"><div class="lw-actions"><button id="lwCopy" class="gray">复制全部</button><button id="lwRefresh" class="gray">刷新</button><button id="lwClear" class="gray">清空</button></div><div id="logList"></div></div></div>';

    var $=function(id){ return root.getElementById(id); };
    var prepBusy=false;
    var pendingNoticeAction=null;

    function showNotice(after)
    {
        pendingNoticeAction=typeof after==='function'?after:null;
        try
        {
            if(ui.min)
            {
                ui.min=false;
                $('panel').classList.remove('collapsed');
                $('toggle').textContent='－';
                $('toggle').title='折叠';
                saveUi();
                clampPos();
            }
        }
        catch(e){}
        $('noticeBox').classList.remove('hidden');
        try{ $('noticeBox').scrollIntoView({block:'nearest'}); }catch(e){}
        render('请先阅读并确认使用前须知');
    }

    function ensureNotice(after)
    {
        if(noticeAcked()) return true;
        showNotice(after);
        return false;
    }

    var UIKEY='zjooc_quiz_ui';
    var ui={x:null,y:null,min:false};
    try
    {
        var savedUi=JSON.parse(localStorage.getItem(UIKEY)||'null');
        if(savedUi&&typeof savedUi==='object')
        {
            ui.x=typeof savedUi.x==='number'?savedUi.x:null;
            ui.y=typeof savedUi.y==='number'?savedUi.y:null;
            ui.min=!!savedUi.min;
        }
    }
    catch(e){}

    function saveUi()
    {
        try { localStorage.setItem(UIKEY,JSON.stringify(ui)); } catch(e){}
    }

    function clampPos()
    {
        if(typeof ui.x!=='number'||typeof ui.y!=='number') return;
        var w=host.offsetWidth||260,h=host.offsetHeight||40;
        ui.x=Math.max(0,Math.min(ui.x,Math.max(0,window.innerWidth-w)));
        ui.y=Math.max(0,Math.min(ui.y,Math.max(0,window.innerHeight-h)));
        host.style.left=ui.x+'px';
        host.style.top=ui.y+'px';
        host.style.right='auto';
        saveUi();
    }

    if(ui.min) $('panel').classList.add('collapsed');
    $('toggle').textContent=ui.min?'＋':'－';
    $('toggle').title=ui.min?'展开':'折叠';
    if(typeof ui.x==='number'&&typeof ui.y==='number')
    {
        host.style.left=ui.x+'px';
        host.style.top=ui.y+'px';
        host.style.right='auto';
    }

    $('toggle').onclick=function(e)
    {
        e.stopPropagation();
        ui.min=$('panel').classList.toggle('collapsed');
        this.textContent=ui.min?'＋':'－';
        this.title=ui.min?'展开':'折叠';
        saveUi();
        clampPos();
    };

    var drag=null;
    $('head').addEventListener('pointerdown',function(e)
    {
        if(e.button!==0||e.target.closest('button')) return;
        var r=host.getBoundingClientRect();
        drag={dx:e.clientX-r.left,dy:e.clientY-r.top};
        host.style.left=r.left+'px';
        host.style.top=r.top+'px';
        host.style.right='auto';
        this.setPointerCapture(e.pointerId);
        e.preventDefault();
    });
    $('head').addEventListener('pointermove',function(e)
    {
        if(!drag) return;
        var w=host.offsetWidth,h=host.offsetHeight;
        var x=Math.max(0,Math.min(e.clientX-drag.dx,Math.max(0,window.innerWidth-w)));
        var y=Math.max(0,Math.min(e.clientY-drag.dy,Math.max(0,window.innerHeight-h)));
        host.style.left=x+'px';
        host.style.top=y+'px';
        ui.x=Math.round(x);
        ui.y=Math.round(y);
    });
    $('head').addEventListener('pointerup',function()
    {
        if(!drag) return;
        drag=null;
        var r=host.getBoundingClientRect();
        ui.x=Math.round(r.left);
        ui.y=Math.round(r.top);
        saveUi();
        clampPos();
    });
    $('head').addEventListener('pointercancel',function()
    {
        if(!drag) return;
        drag=null;
        saveUi();
    });
    window.addEventListener('resize',clampPos);

    var logWin=$('logWin');
    $('lwToggle').onclick=function(e)
    {
        e.stopPropagation();
        var collapsed=logWin.classList.toggle('collapsed');
        this.textContent=collapsed?'＋':'－';
        this.title=collapsed?'展开':'折叠';
    };
    $('lwClose').onclick=function(e)
    {
        e.stopPropagation();
        logWin.classList.add('hidden');
    };
    $('lwRefresh').onclick=function(){ renderLogList(); };
    $('lwCopy').onclick=function()
    {
        var text=readLogs().slice().reverse().map(formatLogLine).join('\n');
        copyPlain(text).then(function(ok)
        {
            var b=$('lwCopy');
            b.textContent=ok?'已复制':'复制失败';
            setTimeout(function(){ try { b.textContent='复制全部'; } catch(e){} },1500);
        });
    };
    $('lwClear').onclick=function()
    {
        if(!W.confirm('确定清空全部日志？')) return;
        writeLogs([]);
        renderLogList();
        updateLogCount();
    };

    var lwDrag=null;
    $('lwHead').addEventListener('pointerdown',function(e)
    {
        if(e.button!==0||e.target.closest('button')) return;
        var r=logWin.getBoundingClientRect();
        lwDrag={dx:e.clientX-r.left,dy:e.clientY-r.top};
        logWin.style.left=r.left+'px';
        logWin.style.top=r.top+'px';
        logWin.style.right='auto';
        this.setPointerCapture(e.pointerId);
        e.preventDefault();
    });
    $('lwHead').addEventListener('pointermove',function(e)
    {
        if(!lwDrag) return;
        var w=logWin.offsetWidth||460,h=logWin.offsetHeight||300;
        var x=Math.max(0,Math.min(e.clientX-lwDrag.dx,Math.max(0,window.innerWidth-w)));
        var y=Math.max(0,Math.min(e.clientY-lwDrag.dy,Math.max(0,window.innerHeight-h)));
        logWin.style.left=x+'px';
        logWin.style.top=y+'px';
    });
    $('lwHead').addEventListener('pointerup',function()
    {
        if(!lwDrag) return;
        lwDrag=null;
    });
    $('lwHead').addEventListener('pointercancel',function(){ lwDrag=null; });

    $('noticeOk').onclick=function(e)
    {
        e.stopPropagation();
        ackNotice();
        $('noticeBox').classList.add('hidden');
        var cb=pendingNoticeAction;
        pendingNoticeAction=null;
        addLog('须知','已确认使用前须知','ok');
        if(typeof cb==='function')
        {
            try{ cb(); }catch(err){}
        }
        else render('已确认使用前须知');
    };

    var notice='';
    var lastQuizState=null;

    function render(msg)
    {
        if(msg!==undefined) notice=msg;
        var nos=Object.keys(store.items).map(Number).sort(function(a,b){ return a-b; });
        var lines=[];
        if(notice) lines.push(notice);
        else if(!isQuizPath()) lines.push('当前不是答题页；可先点「考前准备 → 一键检测」');
        else if(!nos.length) lines.push('就绪，直接点上面的「AI 一键作答」');
        if(nos.length) lines.push('已采集 '+nos.length+' 题：'+nos.join(','));
        $('status').textContent=lines.join('\n');
    }

    var rawAlert=W.alert;
    W.alert=function(msg)
    {
        if(isQuizPath())
        {
            addLog('提示','页面弹窗：'+msg,'warn');
            render('页面提示：'+msg);
            return;
        }
        if(typeof rawAlert==='function') return rawAlert.call(W,msg);
    };

    function refreshPageMode()
    {
        var quiz=isQuizPath();
        if(quiz) syncExamRoute();
        $('ai').disabled=!quiz;
        $('ai').textContent=quiz?'AI 一键作答（自动填完·默认不交卷）':'AI 一键作答（仅答题页可用）';
        $('collect').disabled=!quiz;
        $('fill').disabled=!quiz;
        if(lastQuizState!==quiz)
        {
            lastQuizState=quiz;
            notice='';
            render();
        }
    }

    var provLabels={ark:'火山方舟（豆包）',qwen:'通义千问（百炼）',deepseek:'DeepSeek',custom:'OpenAI 兼容（自定义）'};
    function updateCfgSummary()
    {
        var p=$('provider').value;
        var base=$('base').value.trim();
        var model=$('model').value.trim();
        var key=$('key').value.trim();
        var name=provLabels[p]||'OpenAI 兼容（自定义）';
        if(p==='custom'&&/aliyuncs\.com/i.test(base)) name='阿里云百炼';
        var ok=!!(base&&model&&key);
        $('cfgSummary').textContent=ok?('✓ '+name+' · '+model):'⚠ 未配置，点开填写';
        $('cfgSummary').className='summary '+(ok?'ok':'warn');
        return ok;
    }
    Object.keys(PROVIDERS).forEach(function(k)
    {
        var o=document.createElement('option');
        o.value=k;
        o.textContent=provLabels[k];
        $('provider').appendChild(o);
    });

    $('provider').value=cfg.provider;
    $('base').value=cfg.base;
    $('model').value=cfg.model||((PROVIDERS[cfg.provider]&&PROVIDERS[cfg.provider].model)||'');
    $('key').value=cfg.key;
    $('effort').value=cfg.effort;
    Array.prototype.forEach.call(root.querySelectorAll('input[name=aimode]'),function(rd)
    {
        rd.checked=rd.value===(cfg.aimode||'direct');
    });
    $('cfgBox').addEventListener('toggle',function()
    {
        if(this.open&&!noticeAcked())
        {
            this.open=false;
            showNotice(function(){ $('cfgBox').open=true; });
        }
    });
    if(!updateCfgSummary()) $('cfgBox').open=true;

    function readCfgFromUI()
    {
        var checked=root.querySelector('input[name=aimode]:checked');
        cfg={
            provider:$('provider').value,
            base:$('base').value.trim(),
            model:$('model').value.trim(),
            key:$('key').value.trim(),
            effort:$('effort').value,
            aimode:checked?checked.value:'direct'
        };
        saveCfg();
        return cfg;
    }

    $('provider').onchange=function()
    {
        var p=PROVIDERS[this.value]||PROVIDERS.custom;
        $('base').value=p.base;
        $('model').value=p.model||'';
        updateCfgSummary();
    };

    $('saveCfg').onclick=function()
    {
        if(!ensureNotice(function(){ $('saveCfg').click(); })) return;
        var saved=readCfgFromUI();
        var ok=updateCfgSummary();
        if(ok) $('cfgBox').open=false;
        addLog('配置','保存接口设置：'+saved.provider+' / '+saved.model+'（Key 加密混淆存本机，不写入日志）',ok?'ok':'warn');
        var httpsWarn='';
        try
        {
            var u=new URL(saved.base);
            if(saved.base&&u.protocol!=='https:'&&!/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname)) httpsWarn='接口地址不是 HTTPS，API Key 可能明文传输；建议改用 HTTPS 接口';
        }
        catch(e){}
        if(httpsWarn) addLog('配置',httpsWarn,'warn');
        if(!ok) render('接口还没填完整：地址、模型、Key 都要填');
        else render('接口设置已保存到本机（已加密混淆）'+(httpsWarn?('\n⚠ '+httpsWarn):''));
    };

    $('clearKey').onclick=function()
    {
        if(!W.confirm('确定清除本机保存的 API Key？')) return;
        cfg.key='';
        saveCfg();
        $('key').value='';
        updateCfgSummary();
        addLog('配置','已清除本机保存的 API Key','warn');
        render('已清除本机保存的 API Key');
    };

    $('clearCfg').onclick=function()
    {
        if(!W.confirm('确定清除本地接口配置？Key、地址、模型等都会重置。')) return;
        cfg={provider:'ark',base:PROVIDERS.ark.base,model:'',key:'',effort:'mid',aimode:'direct'};
        try{ storeSet(CFG_STORE,''); }catch(e){}
        try{ localStorage.removeItem(CFGKEY); }catch(e){}
        $('provider').value=cfg.provider;
        $('base').value=cfg.base;
        $('model').value='';
        $('key').value='';
        $('effort').value=cfg.effort;
        Array.prototype.forEach.call(root.querySelectorAll('input[name=aimode]'),function(rd)
        {
            rd.checked=rd.value==='direct';
        });
        updateCfgSummary();
        $('cfgBox').open=true;
        addLog('配置','已清除本地接口配置','warn');
        render('本地接口配置已清除');
    };

    $('clearLogs2').onclick=function()
    {
        if(!W.confirm('确定清空全部日志？')) return;
        writeLogs([]);
        renderLogList();
        updateLogCount();
        render('日志已清空');
    };

    $('ai').onclick=function()
    {
        if(!isQuizPath())
        {
            addLog('操作','当前不是答题页，已忽略 AI 一键作答','warn');
            render('当前不是答题页，请先进入章节测试答题页');
            return;
        }
        if(mode!=='idle')
        {
            addLog('操作','点击 AI 一键作答被忽略：当前有任务正在运行','warn');
            return;
        }
        if(!ensureNotice()) return;
        runAI().catch(function(e){ if(mode==='ai') mode='idle'; addLog('AI','AI 出错：'+e.message,'error'); render('AI 出错：'+e.message); });
    };

    $('collect').onclick=async function()
    {
        if(!isQuizPath())
        {
            addLog('操作','当前不是答题页，已忽略采集','warn');
            render('当前不是答题页，请先进入章节测试答题页');
            return;
        }
        if(mode!=='idle')
        {
            addLog('操作','点击采集整卷并复制被忽略：当前有任务正在运行','warn');
            return;
        }
        mode='collect';
        render('自动采集中…');
        try
        {
            var cr=await collectAll('collect');
            if(mode!=='collect') return;
            var nos=Object.keys(store.items).map(Number).sort(function(a,b){ return a-b; });
            if(cr&&cr.ok)
            {
                var total=(cr.progress&&cr.progress.total)?cr.progress.total:nos.length;
                addLog('采集','采集完成，共 '+nos.length+' 题（全卷 '+total+' 题），开始复制题目','ok');
                render('采集完成，共 '+nos.length+' 题，正在复制题目…');
                var txt=buildText();
                var copied=await copyPlain(txt);
                if(copied)
                {
                    addLog('复制','已复制全部题目，共 '+nos.length+' 题','ok');
                    render('采集完成，共 '+nos.length+' 题，已复制到剪贴板（全卷 '+total+' 题）');
                }
                else
                {
                    addLog('复制','采集完成，但自动复制失败','error');
                    render('采集完成，共 '+nos.length+' 题，但自动复制失败');
                }
            }
            else
            {
                var reason=cr?cr.reason:'未知原因';
                addLog('采集','采集中断：'+reason+'（已采集 '+nos.length+' 题）','error');
                render('采集中断：'+reason+'（已采集 '+nos.length+' 题）');
            }
        }
        catch(e)
        {
            addLog('采集','出错了：'+e.message,'error');
            render('出错：'+e.message);
        }
        finally { if(mode==='collect') mode='idle'; }
    };

    $('fill').onclick=async function()
    {
        if(!isQuizPath())
        {
            addLog('操作','当前不是答题页，已忽略自动填涂','warn');
            render('当前不是答题页，请先进入章节测试答题页');
            return;
        }
        if(mode!=='idle')
        {
            addLog('操作','点击用答案串自动填涂被忽略：当前有任务正在运行','warn');
            return;
        }
        var r=parseAnswers($('ans').value);
        if(!Object.keys(r.map).length)
        {
            var badMsg='答案串无法识别（共 '+r.bad.length+' 个片段，内容不记录）';
            addLog('填涂',badMsg,'warn');
            render('无法识别：'+(r.bad.join(' ')||'答案串为空'));
            return;
        }
        if(r.bad.length)
        {
            notice='已忽略无法识别：'+r.bad.join(' ');
            addLog('填涂','已忽略无法识别的答案片段，共 '+r.bad.length+' 个（内容不记录）','warn');
        }
        addLog('填涂','解析答案串成功，共 '+Object.keys(r.map).length+' 题（答案内容不记录）');
        answers=r.map;
        mode='answer';
        try { await runAnswer('answer',true); }
        catch(e){ addLog('填涂','出错：'+e.message,'error'); render('出错：'+e.message); }
        finally { if(mode==='answer') mode='idle'; }
    };

    $('stop').onclick=function()
    {
        mode='idle';
        if(lastReq&&lastReq.abort) lastReq.abort();
        addLog('操作','点击停止当前任务','warn');
        render('已请求停止');
    };

    $('clear').onclick=function()
    {
        if(!W.confirm('清空已采集的题目？')) return;
        store={ts:Date.now(),items:{}};
        localStorage.removeItem(KEY);
        addLog('操作','清空已采集的题目','warn');
        render('已清空');
    };

    $('diagCopy').onclick=function()
    {
        try
        {
            var txt=buildDiagnosisReport();
            $('diagResult').textContent=txt;
            $('diagResult').classList.remove('hidden');
            copyPlain(txt).then(function(ok)
            {
                addLog('诊断','已生成脱敏诊断信息'+(ok?'并复制':'（复制失败，可手动选择文本）'),ok?'ok':'warn');
                render(ok?'诊断信息已生成并复制到剪贴板':'诊断信息已生成，但复制失败，请手动选择文本');
            });
        }
        catch(e)
        {
            addLog('诊断','生成诊断信息出错：'+e.message,'error');
            render('生成诊断信息出错：'+e.message);
        }
    };

    $('diagDownload').onclick=function()
    {
        try
        {
            var txt=buildDiagnosisReport();
            $('diagResult').textContent=txt;
            $('diagResult').classList.remove('hidden');
            var blob=new Blob([txt],{type:'text/plain;charset=utf-8'});
            var url=URL.createObjectURL(blob);
            var a=document.createElement('a');
            a.href=url;
            a.download='zjooc-diag-'+timeStr(Date.now()).replace(/[^0-9]/g,'')+'.txt';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(function(){ try{ URL.revokeObjectURL(url); }catch(e){} },1000);
            addLog('诊断','已下载脱敏诊断文件','ok');
            render('诊断文件已生成下载');
        }
        catch(e)
        {
            addLog('诊断','下载诊断文件出错：'+e.message,'error');
            render('下载诊断文件出错：'+e.message);
        }
    };

    $('prepCheck').onclick=function()
    {
        runPreCheck();
    };

    $('openLog').onclick=function()
    {
        openLogWindow();
    };

    window.addEventListener('popstate',refreshPageMode);
    window.addEventListener('hashchange',refreshPageMode);
    setInterval(function()
    {
        var q=isQuizPath();
        if(q!==lastQuizState||(q&&examIdFromPath()!==examId)) refreshPageMode();
    },800);
    refreshPageMode();
    migrateLogs();
    updateLogCount();
    addLog('启动','在浙学答题助手 v'+VER+' 已加载（'+(isQuizPath()?'当前为答题页':'当前非答题页，仅考前检测/日志可用')+'）');
    render();
    clampPos();
})();