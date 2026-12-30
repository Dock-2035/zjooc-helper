// ==UserScript==
// @name         在浙学·整卷采集与自动作答
// @namespace    local.zjooc.helper
// @version      3.5
// @description  整卷采集、AI 一键作答（可选思考强度）、自动填涂、逐题保存校验、可选自动交卷；主操作置顶，接口与高级功能折叠收纳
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
    var examId=location.pathname.replace(/\/+$/,'').split('/').pop()||'default';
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
        try { localStorage.setItem(KEY,JSON.stringify(store)); } catch(e){}
    }

    function saveCfg()
    {
        try { localStorage.setItem(CFGKEY,JSON.stringify(cfg)); } catch(e){}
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
        for(var i=0;i<sorted.length;i++)
        {
            if(mode!==activeMode) return {ok:false,stopped:true,msg:'已停止'};
            var n=sorted[i];
            var want=answers[n];
            if(!want) continue;
            render('逐题核对保存：'+n+'/'+sorted[sorted.length-1]);
            var ok=await gotoQuestionByCard(n);
            if(!ok) return {ok:false,msg:'无法跳回第'+n+'题核对'};
            var chk=null,page=null;
            for(var t=0;t<8;t++)
            {
                await sleep(300);
                page=readPage();
                if(!page||page.no!==n) continue;
                chk=checkCurrentAnswer(page,want);
                if(chk.ok) break;
            }
            if(!chk||!chk.ok) return {ok:false,msg:'第'+n+'题核对失败：'+(chk?chk.msg:'页面未加载')};
        }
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
            render('尚有未完成题目，取消自动交卷');
            return;
        }
        var btn=findBtn('交卷');
        if(!btn)
        {
            render('未找到交卷按钮');
            return;
        }
        render('正在自动交卷…');
        var rawConfirm=W.confirm;
        W.confirm=function(){ return true; };
        try
        {
            btn.click();
            var ok=await waitBtnAny(['确定','确认','确认交卷','提交'],4000);
            if(!ok)
            {
                render('已点交卷但未找到确认按钮，请手动确认');
                return;
            }
            ok.click();
            await sleep(1200);
            var txt=document.body.innerText.replace(/\s+/g,'');
            if(/交卷成功|提交成功|已交卷|查看试卷|成绩/.test(txt)) render('已自动交卷，请查看页面结果');
            else render('已点击确认交卷，但未检测到成功提示，请手动确认');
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
        var page=await gotoFirstQuestion();
        if(!page) return {ok:false,reason:'未找到第1题',progress:readProgress()};
        while(mode===activeMode&&page)
        {
            savePage(page);
            render('采集中：第'+page.no+'题');
            var r=await goNext(page,true);
            if(r.status==='last') return {ok:true,progress:readProgress()};
            if(r.status==='blocked') return {ok:false,reason:'第'+page.no+'题后无法翻页',progress:readProgress()};
            if(r.status==='skipped') return {ok:false,reason:'翻页异常：从第'+page.no+'题跳到第'+r.page.no+'题',progress:readProgress()};
            page=r.page;
        }
        return {ok:false,reason:'已停止',progress:readProgress()};
    }

    async function runAnswer(activeMode,allowSubmit)
    {
        render('准备自动作答…');
        var page=await gotoFirstQuestion();
        if(!page)
        {
            render('未返回第1题，已停止');
            return;
        }
        var doneNos=[];
        while(mode===activeMode&&page)
        {
            if(!answers[page.no])
            {
                render('缺少第'+page.no+'题答案，已停止');
                break;
            }
            var res=await applyAnswer(page);
            if(!res.ok)
            {
                render('第'+page.no+'题：'+res.msg);
                break;
            }
            doneNos.push(page.no);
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
                else render(v.stopped?'已停止':('保存校验没通过：'+v.msg));
                break;
            }
            if(r.status==='blocked')
            {
                render('第'+page.no+'题后翻页失败');
                break;
            }
            if(r.status==='skipped')
            {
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
        var c=readCfgFromUI();
        if(!c.base||!c.model||!c.key)
        {
            $('cfgBox').open=true;
            render('请先在「接口设置」里填好 API 地址、模型和 Key');
            return;
        }
        mode='ai';
        try
        {
            render('AI 作答：正在采集题目…');
            var cr=await collectAll('ai');
            if(mode!=='ai') return;
            if(!cr||!cr.ok)
            {
                render('采集失败：'+(cr?cr.reason:'未知原因'));
                return;
            }
            var nos=Object.keys(store.items).map(Number).sort(function(a,b){ return a-b; });
            var total=(cr.progress&&cr.progress.total)?cr.progress.total:nos.length;
            if(!nos.length||nos.length<total)
            {
                render('题目没采全（'+nos.length+'/'+total+'），请手动翻看后重试');
                return;
            }
            render('AI 思考中（'+(c.effort==='off'?'不思考':c.effort)+'），请稍候…');
            var raw=await askAI(c);
            if(mode!=='ai') return;
            var r=parseAnswers(raw);
            if(!Object.keys(r.map).length)
            {
                render('AI 返回无法识别：'+raw.slice(0,120));
                return;
            }
            var miss=nos.filter(function(n){ return !r.map[n]; });
            $('ans').value=nos.map(function(n){ return n+(r.map[n]||'?'); }).join(' ');
            if(miss.length)
            {
                render('AI 少给了第 '+miss.join(',')+' 题的答案，请检查');
                return;
            }
            if(c.aimode==='confirm')
            {
                render('AI 已把答案填入答案框，请核对后点「用答案串自动填涂」');
                return;
            }
            answers=r.map;
            await runAnswer('ai',c.aimode==='auto');
        }
        catch(e)
        {
            if(e.message!=='已停止') render('AI 出错：'+e.message);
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
        +'</style>'
        +'<div id="panel" class="panel"><div class="head" id="head"><b>答题助手 3.5</b><button id="toggle" title="折叠">－</button></div>'
        +'<div class="body">'
        +'<div id="status">就绪，直接点下面的「AI 一键作答」</div>'
        +'<button id="ai" class="green main">AI 一键作答（自动填完·默认不交卷）</button>'
        +'<details id="cfgBox" class="box"><summary>接口设置 <span id="cfgSummary" class="summary"></span></summary><div class="sec">'
        +'<select id="provider"></select>'
        +'<input type="text" id="base" placeholder="API 地址（OpenAI 兼容）">'
        +'<input type="text" id="model" placeholder="模型 / 接入点 ID">'
        +'<input type="password" id="key" placeholder="API Key">'
        +'<div class="row"><span>思考强度</span><select id="effort"><option value="off">关闭</option><option value="low">低</option><option value="mid">中</option><option value="high">高</option></select></div>'
        +'<div class="hint">只存本机，平时不用动；换 Key 或模型时才改。</div>'
        +'<button id="saveCfg" class="gray">保存接口设置</button>'
        +'</div></details>'
        +'<details id="advBox" class="box"><summary>高级 / 手动操作</summary><div class="sec">'
        +'<div class="subtitle">AI 出答案后</div>'
        +'<label class="plain"><input type="radio" name="aimode" value="direct"> 直接填完（默认，不交卷）</label>'
        +'<label class="plain"><input type="radio" name="aimode" value="confirm"> 先只出答案，确认后再填</label>'
        +'<label class="plain"><input type="radio" name="aimode" value="auto"> 填完并按下方“自动交卷”勾选决定</label>'
        +'<div class="subtitle">手动流程</div>'
        +'<div class="grid2"><button id="collect" class="gray">采集整卷</button><button id="copy" class="gray">复制题目</button></div>'
        +'<textarea id="ans" placeholder="答案串，如：1A 2B 3错 6ABCD"></textarea>'
        +'<button id="fill">用答案串自动填涂</button>'
        +'<div class="grid2"><button id="stop" class="gray">停止当前任务</button><button id="clear" class="gray">清空采集</button></div>'
        +'<label class="danger"><input type="checkbox" id="autoSubmit"> ⚠ 作答完成后自动交卷（默认关，危险）</label>'
        +'</div></details>'
        +'</div></div>';

    var $=function(id){ return root.getElementById(id); };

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

    var notice='';

    function render(msg)
    {
        if(msg!==undefined) notice=msg;
        var nos=Object.keys(store.items).map(Number).sort(function(a,b){ return a-b; });
        var lines=[];
        if(notice) lines.push(notice);
        else if(!nos.length) lines.push('就绪，直接点上面的「AI 一键作答」');
        if(nos.length) lines.push('已采集 '+nos.length+' 题：'+nos.join(','));
        $('status').textContent=lines.join('\n');
    }

    W.alert=function(msg){ render('页面提示：'+msg); };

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
        readCfgFromUI();
        var ok=updateCfgSummary();
        if(ok) $('cfgBox').open=false;
        render(ok?'接口设置已保存到本机':'接口还没填完整：地址、模型、Key 都要填');
    };

    $('ai').onclick=function()
    {
        if(mode!=='idle') return;
        runAI().catch(function(e){ if(mode==='ai') mode='idle'; render('AI 出错：'+e.message); });
    };

    $('collect').onclick=async function()
    {
        if(mode!=='idle') return;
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
                render('采集完成，共 '+nos.length+' 题（全卷 '+total+' 题）');
            }
            else render('采集中断：'+(cr?cr.reason:'未知原因')+'（已采集 '+nos.length+' 题）');
        }
        catch(e){ render('出错：'+e.message); }
        finally { if(mode==='collect') mode='idle'; }
    };

    $('fill').onclick=async function()
    {
        if(mode!=='idle') return;
        var r=parseAnswers($('ans').value);
        if(!Object.keys(r.map).length){ render('无法识别：'+(r.bad.join(' ')||'答案串为空')); return; }
        if(r.bad.length) notice='已忽略无法识别：'+r.bad.join(' ');
        answers=r.map;
        mode='answer';
        try { await runAnswer('answer',true); }
        catch(e){ render('出错：'+e.message); }
        finally { if(mode==='answer') mode='idle'; }
    };

    $('stop').onclick=function()
    {
        mode='idle';
        if(lastReq&&lastReq.abort) lastReq.abort();
        render('已请求停止');
    };

    $('copy').onclick=function()
    {
        var t=buildText();
        if(!t){ render('还没有采集到题目'); return; }
        if(navigator.clipboard&&navigator.clipboard.writeText)
        {
            navigator.clipboard.writeText(t).then(function(){ render('已复制，可粘贴发给助手'); }).catch(function(){ render('复制失败，请手动复制'); });
        }
        else
        {
            var ta=document.createElement('textarea');
            ta.value=t;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
            render('已复制，可粘贴发给助手');
        }
    };

    $('clear').onclick=function()
    {
        if(!W.confirm('清空已采集的题目？')) return;
        store={ts:Date.now(),items:{}};
        localStorage.removeItem(KEY);
        render('已清空');
    };

    render();
    clampPos();
})();
