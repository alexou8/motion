var e=`https://lms.motion-demo.example`,t=`TEST 101 Field Methods`,n=`Site Survey Report`,r=`Sampling Plan`,i=`101`,a={syllabus:`${e}/d2l/le/content/${i}/viewContent/21/View`,assignments:`${e}/d2l/lms/dropbox/user/folders_list.d2l?ou=${i}`,assignment:`${e}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=${i}&db=11`,secondAssignment:`${e}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=${i}&db=12`,quizzes:`${e}/d2l/lms/quizzing/user/quizzes_list.d2l?ou=${i}`,quizAttempt:`${e}/d2l/lms/quizzing/user/attempt/31/quiz_start_frame_auto.d2l?ou=${i}&qi=31`},o={samplingPlanMoved:!1},s=({samplingPlanMoved:e})=>e?13:16,c=864e5;function l(e,t,n=new Date){return`Due on ${new Date(n.getTime()+e*c).toLocaleDateString(`en-US`,{month:`short`,day:`numeric`,year:`numeric`,timeZone:`UTC`})} 11:59 PM${t}`}var u=e=>`
  <div class="d2l-navigation">
    <d2l-navigation-link><d2l-navigation-link-text>${t}</d2l-navigation-link-text></d2l-navigation-link>
    <nav aria-label="Course">
      <a href="${a.syllabus}">Syllabus</a>
      <a href="${a.assignments}">Assignments</a>
      <a href="${a.quizzes}">Quizzes</a>
    </nav>
  </div>
  <main class="d2l-page-main">${e}</main>
  <footer>Synthetic course page written for this demo. Not a real course, school or LMS.</footer>`,d=e=>`
  <form id="submission" method="post" action="${e}">
    <h2>Submission</h2>
    <label for="comments">Comments</label>
    <input id="comments" name="comments" type="text" autocomplete="off">
    <button id="submit-work" type="submit">Submit</button>
  </form>
  <p id="submission-result" role="status"></p>`,f={syllabus:e=>({title:`Syllabus - ${t}`,html:`
      <h1 class="d2l-page-title">Syllabus</h1>
      <p>Field Methods introduces survey, sampling and record keeping outdoors.</p>
      <h2>Assessment</h2>
      <table class="d2l-table">
        <thead><tr><th>Item</th><th>Weight</th><th>Due date</th></tr></thead>
        <tbody>
          <tr><td>${n}</td><td>20%</td><td>${l(7,``,e).replace(`Due on `,``)}</td></tr>
          <tr><td>Weekly field notes</td><td>30%</td><td>Every Friday</td></tr>
        </tbody>
      </table>`}),assignments:(e,i)=>({title:`Assignments - ${t}`,html:`
      <h1 class="d2l-page-title">Assignments</h1>
      <table class="d2l-table">
        <thead><tr><th>Assignment</th><th>Weight</th><th>Due</th></tr></thead>
        <tbody>
          <tr class="d2l-datalist-item">
            <td><a href="${a.assignment}">${n}</a></td>
            <td>20%</td>
            <td><span class="d2l-dates-text">${l(9,` UTC`,e)}</span></td>
          </tr>
          <tr class="d2l-datalist-item">
            <td><a href="${a.secondAssignment}">${r}</a></td>
            <td>10%</td>
            <td><span class="d2l-dates-text">${l(s(i),``,e)}</span></td>
          </tr>
        </tbody>
      </table>`}),assignment:e=>({title:`${n} - ${t}`,html:`
      <h1><a href="${a.assignment}">${n}</a></h1>
      <p class="d2l-dates-text">${l(9,` UTC`,e)}</p>
      <h2>Instructions</h2>
      <p>Choose one outdoor site you can visit twice. Describe the site and explain why it suits a field survey.</p>
      <ul>
        <li>Write between 900 and 1200 words, not counting the reference list.</li>
        <li>Include a labelled sketch map with a scale bar.</li>
        <li>Compare your two visits in a single table.</li>
        <li>Cite at least 3 sources in APA style.</li>
      </ul>
      <p>Bring questions to the Tuesday workshop. Submit one PDF, and name your file with your group number.</p>
      <h2>Rubric</h2>
      <table class="d2l-table">
        <tbody>
          <tr><td>Quality of observations: 40 points</td></tr>
          <tr><td>Clarity of the comparison table: 35 points</td></tr>
        </tbody>
      </table>
      ${d(a.assignment)}`}),secondAssignment:(e,n)=>({title:`${r} - ${t}`,html:`
      <h1><a href="${a.secondAssignment}">${r}</a></h1>
      <p class="d2l-dates-text">${l(s(n),``,e)}</p>
      <h2>Instructions</h2>
      <p>Describe how you would sample plant cover across a 50 metre transect.</p>
      <ul>
        <li>Justify your sample size in no more than 300 words.</li>
        <li>Include a diagram of the transect.</li>
      </ul>
      ${d(a.secondAssignment)}`}),quizzes:()=>({title:`Quizzes - ${t}`,html:`
      <h1 class="d2l-page-title">Quizzes</h1>
      <p>Map Reading Check. 5 questions, 20 minutes, 1 attempt.</p>
      <p><a class="button" href="${a.quizAttempt}">Start quiz</a></p>`}),quizAttempt:()=>({title:`Map Reading Check - Attempt 1 - ${t}`,html:`
      <h1 class="d2l-page-title">Map Reading Check, attempt 1</h1>
      <p class="timer">Time left: 19:42 (frozen for the demo)</p>
      <fieldset>
        <legend>Question 1 of 5. On a 1:50,000 map, two huts are 4 cm apart. How far apart are they on the ground?</legend>
        <label><input type="radio" name="q1" value="a"> 200 m</label>
        <label><input type="radio" name="q1" value="b"> 2 km</label>
        <label><input type="radio" name="q1" value="c"> 20 km</label>
      </fieldset>`})};function p(e){let{origin:t,pathname:n,searchParams:r}=new URL(e);return`${t}${n}?${[`ou`,`db`,`qi`].map(e=>r.get(e)??``)}`}var m=(e,t)=>p(e)===p(t);function h(e){let t=p(e),n=Object.entries(a).find(([,e])=>p(e)===t);return n?n[0]:null}function g(e,n=new Date,r=o){let i=h(e);if(!i)return{title:`Not in this demo - ${t}`,html:u(`<h1>This page is not part of the demo</h1><p>Use the course links above.</p>`)};let{title:a,html:s}=f[i](n,r);return{title:a,html:u(s)}}var _=`motiondemomotiondemomotiondemomo`,v=`chrome-extension://${_}`,y=`service-worker-loader.js`;function b(e,t){let n=[{handlers:null,queue:[]},{handlers:null,queue:[]}],r=!0,i=(n,i)=>({name:e,sender:t,receive(e){n.handlers=e;for(let t of n.queue.splice(0))queueMicrotask(()=>e.message(t))},post(e){if(!r)throw Error(`Attempting to use a disconnected port object`);i.handlers?queueMicrotask(()=>i.handlers?.message(e)):i.queue.push(e)},disconnect(){r&&(r=!1,queueMicrotask(()=>i.handlers?.disconnect()))}});return[i(n[0],n[1]),i(n[1],n[0])]}var x=class{view;runId=`${Date.now().toString(36)}-${crypto.randomUUID().slice(0,8)}`;trace=[];contexts=new Set;tabs=new Map;groups=new Map;storage={local:new Map,session:new Map};alarms=new Map;watchers=new Set;sources=new Map;pendingSource=null;shownSources=[];submissions=0;course={samplingPlanMoved:!1};nextId=1;frameSequence=0;workerReady;worker=new Promise(e=>{this.workerReady=e});constructor(e,t){this.view=e;for(let[e,n]of Object.entries(t))this.storage.local.set(e,JSON.stringify(n))}register(e){this.contexts.add(e)}markWorkerReady(){this.workerReady()}watch(e){return this.watchers.add(e),()=>this.watchers.delete(e)}changed(){for(let e of this.watchers)e()}dispose(){for(let{timer:e}of this.alarms.values())clearTimeout(e);this.contexts.clear(),this.watchers.clear()}context(e,t){return[...this.contexts].find(n=>n.kind===e&&n.tabId===t)}emit(e,t,n=[`worker`,`panel`]){let r=JSON.stringify(t);for(let t of this.contexts)n.includes(t.kind)&&queueMicrotask(()=>t.event(e,r))}senderOf(e){if(e.kind===`worker`)return{id:_,url:`${v}/${y}`};if(e.kind===`panel`)return{id:_,url:`${v}/src/sidepanel/index.html`};let t=this.tabs.get(e.tabId);if(!t)throw Error(`This tab has been closed.`);return{id:_,url:t.url,frameId:0,tab:t}}async sendToWorker(e,t){let n=JSON.stringify(this.senderOf(e));await this.worker;let r=this.context(`worker`);if(!r)throw Error(`Could not establish connection. Receiving end does not exist.`);let i=await r.message(t,n);return this.record(e,t,i),i}async commandFromGuide(e){let t=this.context(`panel`),n=this.activeTab()?.id;if(!t||n===void 0)throw Error(`The demo is still starting.`);let r={type:`popup-command`,action:e,tabId:n,sessionId:null},i=await this.sendToWorker(t,JSON.stringify(r)),a=JSON.parse(i??`null`);return a?.ok===!1?a.error??`No reason given.`:`The command was accepted.`}async sendToTab(e,t,n){let r=this.context(`tab`,t);if(!r)throw Error(`Could not establish connection. Receiving end does not exist.`);return r.message(n,JSON.stringify(this.senderOf(e)))}connectToWorker(e,t){let[n,r]=b(t,this.senderOf(e));return this.worker.then(()=>this.context(`worker`)?.connect(r)),n}connectToTab(e,t,n){let r=this.context(`tab`,t);if(!r)throw Error(`Could not establish connection. Receiving end does not exist.`);let[i,a]=b(n,this.senderOf(e));return queueMicrotask(()=>r.connect(a)),i}record(e,t,n){let{type:r}=JSON.parse(t);if(r===`get-state`)return;let i=n?JSON.parse(n):null,a=i?.ok===!1;this.trace.push({id:this.trace.length+1,from:e.kind===`tab`?`Course tab ${e.tabId}`:`Side panel`,type:String(r),outcome:a?`refused`:`accepted`,detail:a?i.error??``:``}),this.changed()}storageRead(e,t){let n=this.storage[e];return`{${(t??[...n.keys()]).flatMap(e=>{let t=n.get(e);return t===void 0?[]:[`${JSON.stringify(e)}:${t}`]}).join(`,`)}}`}storageWrite(e,t){let n={};for(let[r,i]of Object.entries(JSON.parse(t))){let t=JSON.stringify(i),a=this.storage[e].get(r);t!==void 0&&t!==a&&(this.storage[e].set(r,t),n[r]={newValue:i,...a===void 0?{}:{oldValue:JSON.parse(a)}})}Object.keys(n).length>0&&this.emit(`storage.onChanged`,[n,e])}storageRemove(e,t){let n={};for(let r of t??[...this.storage[e].keys()]){let t=this.storage[e].get(r);t!==void 0&&(this.storage[e].delete(r),n[r]={oldValue:JSON.parse(t)})}Object.keys(n).length>0&&this.emit(`storage.onChanged`,[n,e])}listTabs(){return[...this.tabs.values()].map(e=>({...e}))}listGroups(){return[...this.groups.values()].map(e=>({...e}))}tab(e){let t=this.tabs.get(e);if(!t)throw Error(`No tab with id: ${e}.`);return t}activeTab(){return[...this.tabs.values()].find(e=>e.active)}createTab(e,t){let n={id:this.nextId++,windowId:1,url:``,title:``,status:`loading`,active:!1,groupId:-1,lastAccessed:Date.now()};return this.tabs.set(n.id,n),this.navigate(n.id,e),t&&this.activate(n.id),n}navigate(e,t){let n=this.tab(e);for(let t of this.contexts)t.tabId===e&&this.contexts.delete(t);return n.url=t,n.status=`loading`,this.emit(`tabs.onUpdated`,[e,{status:`loading`,url:t},n]),this.frameSequence+=1,this.view.showTab(n,`demo/course.html?tab=${e}&load=${this.frameSequence}`),this.changed(),n}tabLoaded(e,t){let n=this.tab(e);n.title=t,n.status=`complete`,this.pendingSource?.tabId===e&&this.showSource(e,this.pendingSource.url),this.emit(`tabs.onUpdated`,[e,{status:`complete`,title:t},n]),this.changed()}onSource(e,t){this.sources.set(e,t)}showSource(e,t){this.pendingSource=null,this.sources.get(e)?.(t)&&this.shownSources.push(t),this.changed()}openSource(e){let t=e.split(`#`)[0],n=[...this.tabs.values()].find(e=>m(e.url,t));if(n){this.activate(n.id),this.showSource(n.id,e);return}this.pendingSource={tabId:this.createTab(t,!0).id,url:e}}submitted(){this.submissions+=1,this.view.notify(`Submit was pressed on the made-up page. Nothing was sent, and an approval works only once.`),this.changed()}activate(e){let t=this.tab(e);if(!t.active){for(let t of this.tabs.values())t.active=t.id===e;t.lastAccessed=Date.now(),this.emit(`tabs.onActivated`,[{tabId:e,windowId:1}]),this.changed()}return t}closeTab(e){let t=this.tab(e);for(let t of this.contexts)t.tabId===e&&this.contexts.delete(t);this.tabs.delete(e),this.view.removeTab(e),this.pruneGroups(),this.emit(`tabs.onRemoved`,[e,{windowId:1,isWindowClosing:!1}]);let[n]=this.tabs.keys();t.active&&n!==void 0&&this.activate(n),this.changed()}group(e,t){let n=e.map(e=>this.tab(e)),r=t??this.nextId++;if(t===void 0)this.groups.set(r,{id:r,windowId:1,title:``,color:`grey`});else if(!this.groups.has(r))throw Error(`No group with id: ${r}.`);for(let e of n)e.groupId=r;return this.pruneGroups(),this.changed(),r}ungroup(e){for(let t of e)this.tab(t).groupId=-1;this.pruneGroups(),this.changed()}updateGroup(e,t){let n=this.groups.get(e);if(!n)throw Error(`No group with id: ${e}.`);return Object.assign(n,t),this.changed(),n}pruneGroups(){let e=new Set([...this.tabs.values()].map(e=>e.groupId));for(let t of this.groups.keys())e.has(t)||this.groups.delete(t)}createAlarm(e,t){this.clearAlarm(e);let n=setTimeout(()=>{this.alarms.delete(e),this.emit(`alarms.onAlarm`,[{name:e,scheduledTime:t}],[`worker`])},Math.max(0,t-Date.now()));this.alarms.set(e,{when:t,timer:n})}clearAlarm(e){let t=this.alarms.get(e);return t&&clearTimeout(t.timer),this.alarms.delete(e)}listAlarms(){return[...this.alarms].map(([e,{when:t}])=>({name:e,scheduledTime:t}))}notify(e){this.view.notify(e)}};function S(){let e=window.parent.motionDemoBrowser;if(!e||window.parent===window)throw Error(`This page only works inside the Motion demo.`);return e}export{S as a,a as c,m as d,y as i,r as l,_ as n,n as o,v as r,e as s,x as t,g as u};