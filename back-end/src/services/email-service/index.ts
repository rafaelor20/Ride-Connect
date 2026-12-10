import * as nodemailer from 'nodemailer';

function isSmtpConfigured(): boolean {
  return Boolean((process.env.MAIL_HOST || '').trim());
}

async function sendEmail(to: string, subject: string, html: string) {
  if (!isSmtpConfigured()) {
    /* eslint-disable no-console */
    console.log('================================================================');
    console.log('[Email Dev Fallback] MAIL_HOST not configured. Email logged below:');
    console.log(`To: ${to}`);
    console.log(`Subject: ${subject}`);
    console.log(`Content: ${html}`);
    console.log('================================================================');
    /* eslint-enable no-console */
    return;
  }

  try {
    const transporter = nodemailer.createTransport({
      host: process.env.MAIL_HOST,
      port: Number(process.env.MAIL_PORT) || 587,
      secure: Number(process.env.MAIL_PORT) === 465,
      auth: {
        user: process.env.MAIL_USER,
        pass: process.env.MAIL_PASSWORD,
      },
    });

    await transporter.sendMail({
      from: process.env.MAIL_FROM,
      to,
      subject,
      html,
    });
  } catch (error) {
    /* eslint-disable-next-line no-console */
    console.error('Error sending email:', error);
    throw error;
  }
}

export const emailService = {
  sendEmail,
};
