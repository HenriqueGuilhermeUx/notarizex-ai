// Remetente único dos e-mails do SmartBots.
// smartbots.club ainda não está verificado no Resend; até lá usamos o domínio
// verificado notify.trynexa.com.br. Para trocar, defina RESEND_FROM no Netlify.
const EMAIL_FROM = process.env.RESEND_FROM || 'SmartBots <smartbots@notify.trynexa.com.br>';
module.exports = { EMAIL_FROM };
