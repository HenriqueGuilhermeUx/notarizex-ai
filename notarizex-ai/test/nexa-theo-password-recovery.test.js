'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {answer}=require('../netlify/functions/lib/nexa-resolutive-support');
const {resolveReactiveTurn,NEXA_BOT_ID}=require('../netlify/functions/lib/nexa-reactive-onboarding');

test('Theo sends only official password recovery link and offers human handoff',()=>{
  const p=resolveReactiveTurn({botId:NEXA_BOT_ID,message:'Esqueci minha senha',
    hasExistingInbox:true,latestOutbound:'',humanPending:false});
  assert.equal(p.handled,true);
  assert.equal(p.handoffRequested,true);
  assert.match(p.reply,/https:\/\/trynexa\.com\.br\/recuperar-senha/);
  assert.match(p.reply,/não recebe nem confere códigos/);
});
test('Theo never treats caller as account owner or issues reset code',()=>{
  const p=answer('O codigo de senha nao chegou');
  assert.equal(p.kind,'handoff');
  assert.match(p.reply,/este chat não recebe nem confere códigos/);
  assert.doesNotMatch(p.reply,/sua senha foi alterada|codigo enviado com sucesso/i);
});
test('Other business topics retain existing support resolution',()=>{
  const p=answer('Qual e a taxa para transferir USDC?');
  assert.equal(p.kind,'answer');
  assert.equal(p.reason,'nexa_transfer_help');
});
