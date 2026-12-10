import type {GroupMessage} from './group-chat';
/** One playback lane per call. A new user turn or hangup aborts the current lane. */
export class GroupVoiceQueue {
  private items:GroupMessage[]=[];
  private seen=new Set<string>();
  private controller:AbortController|null=null;
  private cycle=0;
  private running=false;
  constructor(private readonly speak:(message:GroupMessage,signal:AbortSignal)=>Promise<void>,private readonly failed:(message:GroupMessage,error:unknown)=>void=()=>{}){}
  begin(history:GroupMessage[]) {this.cancel();this.seen=new Set(history.map(m=>m.id));}
  enqueue(messages:GroupMessage[]) {
    for(const message of messages) {
      if(this.seen.has(message.id))continue;
      this.seen.add(message.id);
      if(message.role==='assistant'&&message.speakerId&&message.content.trim())this.items.push(message);
    }
    void this.drain();
  }
  cancel() {this.cycle++;this.items=[];this.controller?.abort();this.controller=null;this.running=false;}
  private async drain() {
    if(this.running)return;
    this.running=true;const cycle=this.cycle;
    try {
      while(cycle===this.cycle&&this.items.length) {
        const message=this.items.shift()!,controller=new AbortController();this.controller=controller;
        try {await this.speak(message,controller.signal);}catch(error){if(!controller.signal.aborted && cycle===this.cycle)this.failed(message,error);}
      }
    }finally{if(cycle===this.cycle){this.running=false;this.controller=null;}}
  }
}
