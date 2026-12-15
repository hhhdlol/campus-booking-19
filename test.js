const assert=require('node:assert/strict')
const {spawn}=require('node:child_process')
const path=require('node:path')
const os=require('node:os')
const dir=require('node:fs').mkdtempSync(path.join(os.tmpdir(),'booking-test-'))
const server=spawn(process.execPath,['server.js'],{cwd:__dirname,env:{...process.env,PORT:'0',HOST:'127.0.0.1',DB_PATH:path.join(dir,'test.sqlite'),DEMO_PASSWORD:''}})
server.stderr.pipe(process.stderr)
server.stdout.once('data',async data=>{
    try{
        const base='http://127.0.0.1:'+String(data).trim().split(' ').pop()+'/api/'
        async function call(path,body,cookie='',status=200){
            const r=await fetch(base+path,{method:body?'POST':'GET',headers:{cookie,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined})
            const result=await r.json()
            assert.equal(r.status,status,path+' '+JSON.stringify(result))
            return {value:result,cookie:r.headers.get('set-cookie')?.split(';')[0]}
        }
        assert.equal((await call('rooms')).value.length,15)
        assert.equal((await call('rooms/204')).value.id,204)
        const user={name:'Анна Смирнова',email:'anna@example.org',password:'Example-123'}
        const a=(await call('register',user)).cookie
        await call('register',user,'',409)
        const b=(await call('register',{...user,email:'b@example.org'})).cookie
        await call('login',{...user,password:'Test-fail'},'',401)
        const date=new Date(Date.now()+2*86400000)
        while([0,6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate()+1)
        const day=date.toISOString().slice(0,10)
        const booking={room:204,day,start:10,finish:12}
        await call('bookings',booking,'',401)
        await call('bookings',{...booking,day:'2020-01-01'},a,400)
        await call('bookings',{...booking,finish:9},a,400)
        const {id}=(await call('bookings',booking,a,201)).value
        await call('bookings',{...booking,start:11,finish:13},b,409)
        await call('bookings',{...booking,start:9,finish:15},a,409)
        await call('bookings',{...booking,start:12,finish:13},b,201)
        assert.equal((await call('bookings',null,b)).value.length,1)
        assert.equal((await call('schedule?room=204&from='+day)).value.length,3)
        await call('cancel',{id},b,404)
        await call('cancel',{id},a)
        const result=await Promise.all([a,b].map(cookie=>fetch(base+'bookings',{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify(booking)})))
        assert.deepEqual(result.map(r=>r.status).sort(),[201,409])
        await call('logout',{},a)
        await call('bookings',null,a,401)
        const again=(await call('login',user)).cookie
        assert.equal((await call('me',null,again)).value.email,user.email)
        await call('feedback',{name:user.name,email:user.email,message:'Тест формы'},'',201)
        await call('feedback',{name:user.name,email:'no',message:'Тест формы'},'',400)
        console.log('OK: rooms, login, sessions, time checks, conflicts, concurrency, ownership, cancellation, feedback')
    } finally {server.kill()}
})

