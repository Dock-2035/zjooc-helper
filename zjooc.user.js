// ==UserScript==
// @name         在浙学·整卷采集与自动作答
// @namespace    local.zjooc.helper
// @version      3.3
// @description  整卷采集、AI 一键作答（可选思考强度）、自动填涂、可选自动交卷、悬浮窗可拖动可折叠、修复多选保存
// @match        https://www.zjooc.cn/ucenter/student/course/study/*/singleQuestion/do/*
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      ark.cn-beijing.volces.com
// @connect      api.deepseek.com
// @connect      dashscope.aliyuncs.com
// @connect      *
// @updateURL    https://fastly.jsdelivr.net/gh/Dock-2035/zjooc-helper@main/zjooc.user.js
// @downloadURL  https://fastly.jsdelivr.net/gh/Dock-2035/zjooc-helper@main/zjooc.user.js
// ==/UserScript==

(function()
{
    'use strict';

    var W=(typeof unsafeWindow!=='undefined'&&unsafeWindow)?unsafeWindow:window;
    var examId=location.pathname.split('/').pop()||'default';
    var KEY='zjooc_quiz_'+examId;
    var CFGKEY='zjooc_quiz_cfg';
    var store={ts:Date.now(),items:{}};
    var cfg={provider:'ark',base:'https://ark.cn-beijing.volces.com/api/v3',model:'',key:'',effort:'mid',aimode:'direct'};
    var mode='idle';
    var answers={};
    var lastReq=null;

    try
    {
        var saved=JSON.parse(localStorage.getItem(KEY)||'null');
        if(saved&&saved.ts&&Date.now()-saved.ts<4*3600*1000&&saved.items) store=saved;
    }
    catch(e){}

    try
    {
        var savedCfg=JSON.parse(localStorage.getItem(CFGKEY)||'null');
        if(savedCfg&&typeof savedCfg==='object')
        {
            Object.keys(cfg).forEach(function(k){ if(savedCfg[k]!==undefined) cfg[k]=savedCfg[k]; });
        }
    }
    catch(e){}

    var PROVIDERS={
        ark:{base:'https://ark.cn-beijing.volces.com/api/v3',model:'doubao-seed-1-6-250615'},
        qwen:{base:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen-plus'},
        deepseek:{base:'https://api.deepseek.com/v1',model:'deepseek-chat'},
        custom:{base:'',model:''}
    };

    function save()
    {
        localStorage.setItem(KEY,JSON.stringify(store));
    }

    function saveCfg()
    {
        localStorage.setItem(CFGKEY,JSON.stringify(cfg));
    }

    function sleep(ms)
    {
        return new Promise(function(res){ setTimeout(res,ms); });
    }

    function getInputs()
    {
        return [].slice.call(document.querySelectorAll('input[type=radio],input[type=checkbox]'));
    }

    function optionLetter(t)
    {
        var s=(t||'').replace(/\s+/g,'');
        var m=s.match(/^[^\w]{0,3}([A-D])[.．、:：]/);
        return m?m[1]:'';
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
        if(page.type.indexOf('判断')>=0)
            return (want==='对'&&t.indexOf('正确')>=0)||(want==='错'&&t.indexOf('错误')>=0);
        var letter=optionLetter(t);
        return !!letter&&want.indexOf(letter)>=0;
    }

    function readPage()
    {
        var text=document.body.innerText.replace(/\r/g,'');
        var m=text.match(/(\d+)\s*[、.．]\s*([\u4e00-\u9fa5]{0,4}题)/);
        if(!m) return null;
        var block=text.slice(m.index);
        var cut=block.search(/试卷完成进度|答题卡/);
        if(cut>0) block=block.slice(0,cut);
        block=block.replace(/\s*标记本题\s*/,'\n');
        block=block.replace(/上一题\s*下一题\s*$/,'');
        return {no:+m[1],type:m[2],text:block.trim(),optCount:getInputs().length};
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
            if(lis[i].textContent.trim()===String(n))
            {
                lis[i].click();
                return true;
            }
        }
        return false;
    }

    async function waitQuestionChange(oldNo,timeout)
    {
        var t0=Date.now();
        while(Date.now()-t0<timeout)
        {
            await sleep(250);
            var p=readPage();
            if(p&&p.no!==oldNo&&(p.optCount>=2||/(填空|简答|论述|材料)/.test(p.type))) return p;
        }
        return null;
    }

    async function getCurrentPage(timeout)
    {
        var t0=Date.now();
        while(Date.now()-t0<timeout)
        {
            var p=readPage();
            if(p&&(p.optCount>=2||/(填空|简答|论述|材料)/.test(p.type))) return p;
            await sleep(250);
        }
        return readPage();
    }

    async function gotoFirstQuestion()
    {
        var p=await getCurrentPage(2000);
        if(p&&p.no===1) return p;
        if(gotoQuestion(1))
        {
            await sleep(500);
            var dlg=findBtn('确定')||findBtn('确认');
            if(dlg) dlg.click();
            var np=await waitQuestionChange(p?p.no:0,5000);
            if(np&&np.no===1) return np;
        }
        for(var i=0;i<30;i++)
        {
            p=readPage();
            if(p&&p.no===1) return p;
            var prev=findBtn('上一题');
            if(!prev) break;
            prev.click();
            await sleep(500);
        }
        return readPage();
    }

    async function goNext(page,allowPlaceholder)
    {
        var nx=findBtn('下一题');
        if(!nx) return {status:'last'};
        nx.click();
        var np=await waitQuestionChange(page.no,2600);
        if(np) return {status:'moved',page:np};
        var btn=findBtn('下一题');
        if(btn)
        {
            btn.click();
            np=await waitQuestionChange(page.no,2600);
            if(np) return {status:'moved',page:np};
        }
        if(!allowPlaceholder) return {status:'blocked'};
        var first=getInputs()[0];
        if(first)
        {
            first.click();
            await sleep(220);
            var b2=findBtn('下一题');
            if(b2) b2.click();
            np=await waitQuestionChange(page.no,4000);
            if(np) return {status:'moved',page:np};
        }
        return {status:'blocked'};
    }

    async function applyAnswer(page)
    {
        var want=answers[page.no];
        if(!want) return {ok:false,msg:'缺少答案'};
        if(!getInputs().length) return {ok:false,msg:'未找到选项控件'};
        var isMulti=page.type.indexOf('多选')>=0;
        for(var round=0;round<12;round++)
        {
            var inputs=getInputs();
            var wrong=inputs.filter(function(inp){ return wantsInput(inp,page,want)!==inp.checked; });
            if(!wrong.length)
            {
                await sleep(350);
                var again=getInputs();
                var remain=again.filter(function(inp){ return wantsInput(inp,page,want)!==inp.checked; });
                if(!remain.length) return {ok:true};
                inputs=again;
                wrong=remain;
            }
            var target=wrong[0];
            if(!isMulti)
            {
                var hit=wrong.filter(function(inp){ return wantsInput(inp,page,want); });
                if(hit.length) target=hit[0];
            }
            target.click();
            await sleep(isMulti?260:180);
        }
        var rest=getInputs().filter(function(inp){ return wantsInput(inp,page,want)!==inp.checked; }).length;
        return rest?{ok:false,msg:'有 '+rest+' 个选项没点中'}:(rest?{ok:false,msg:'有 '+rest+' 个选项没点中'}:{ok:true});
    }
