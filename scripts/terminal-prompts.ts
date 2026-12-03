import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'

/** Readline keeps terminal echo disabled; password text and cursor redraws never reach the output stream. */
export function terminalPrompts(){
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw new Error('请在交互式终端运行，不能通过管道传入密码。')
  let hidden=false
  const output=new Writable({write(chunk,encoding,callback){if(!hidden)process.stdout.write(chunk,encoding);callback()}})
  const controller=new AbortController(),rl=createInterface({input:process.stdin,output,terminal:true,historySize:0})
  rl.on('SIGINT',()=>{controller.abort();rl.close()})
  rl.on('close',()=>controller.abort())
  return {
    async ask(prompt:string,secret=false){
      if(secret){process.stdout.write(prompt);hidden=true}
      try{return await rl.question(secret?'':prompt,{signal:controller.signal})}
      finally{hidden=false;if(secret)process.stdout.write('\n')}
    },
    close(){rl.close()},
  }
}
