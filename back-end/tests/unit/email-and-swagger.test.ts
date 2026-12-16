import * as nodemailer from 'nodemailer';
import { emailService } from '@/services/email-service';
import { swaggerSpecs } from '@/config/swagger';

jest.mock('nodemailer');
const mockedNodemailer = nodemailer as jest.Mocked<typeof nodemailer>;

describe('emailService', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetAllMocks();
    process.env = { ...originalEnv };
    delete process.env.MAIL_HOST;
    delete process.env.MAIL_PORT;
    delete process.env.MAIL_USER;
    delete process.env.MAIL_PASSWORD;
    delete process.env.MAIL_FROM;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('logs the email to console and skips SMTP when MAIL_HOST is not configured', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(
      emailService.sendEmail(
        'user@test.com',
        'Password Reset',
        'Reset link: http://localhost:8080/reset-password?token=1234',
      ),
    ).resolves.toBeUndefined();

    expect(mockedNodemailer.createTransport).not.toHaveBeenCalled();
    const loggedOutput = logSpy.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(loggedOutput).toContain('user@test.com');
    expect(loggedOutput).toContain('Password Reset');
    expect(loggedOutput).toContain('http://localhost:8080/reset-password?token=1234');

    logSpy.mockRestore();
  });

  it('sends email via nodemailer when MAIL_HOST is configured', async () => {
    process.env.MAIL_HOST = 'smtp.example.com';
    process.env.MAIL_PORT = '587';
    process.env.MAIL_USER = 'smtp-user';
    process.env.MAIL_PASSWORD = 'smtp-password';
    process.env.MAIL_FROM = 'noreply@rideconnect.com';

    const sendMailMock = jest.fn().mockResolvedValue({ messageId: 'ok' });
    mockedNodemailer.createTransport.mockReturnValue({
      sendMail: sendMailMock,
    } as unknown as nodemailer.Transporter);

    await emailService.sendEmail('user@test.com', 'Password Reset', '<p>Token 1234</p>');

    expect(mockedNodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.example.com',
        port: 587,
        secure: false,
      }),
    );
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'noreply@rideconnect.com',
        to: 'user@test.com',
        subject: 'Password Reset',
        html: '<p>Token 1234</p>',
      }),
    );
  });
});

describe('swaggerSpecs', () => {
  it('exposes /api as default server and documents Authentication, Users, and Rides endpoints', () => {
    const specs = swaggerSpecs as {
      servers?: Array<{ url: string }>;
      paths?: Record<string, unknown>;
    };

    expect(specs.servers?.[0]?.url).toBe('/api');
    expect(specs.paths).toBeDefined();
    expect(specs.paths?.['/auth/sign-in']).toBeDefined();
    expect(specs.paths?.['/auth/forgot-password']).toBeDefined();
    expect(specs.paths?.['/auth/reset-password']).toBeDefined();
    expect(specs.paths?.['/users']).toBeDefined();
    expect(specs.paths?.['/ride/estimate']).toBeDefined();
    expect(specs.paths?.['/ride/confirm']).toBeDefined();
    expect(specs.paths?.['/ride']).toBeDefined();
  });

  it('documents the limit query parameter with default 10 on ride query endpoints', () => {
    type SwaggerParam = { name: string; in: string; schema?: { default?: number; minimum?: number } };
    const specs = swaggerSpecs as {
      paths?: Record<string, Record<string, { parameters?: SwaggerParam[] }>>;
    };

    const getRideParams = specs.paths?.['/ride']?.get?.parameters || [];
    const estimateParams = specs.paths?.['/ride/estimate']?.post?.parameters || [];

    expect(getRideParams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'limit',
          in: 'query',
          schema: expect.objectContaining({ default: 10, minimum: 1 }),
        }),
      ]),
    );

    expect(estimateParams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'limit',
          in: 'query',
          schema: expect.objectContaining({ default: 10, minimum: 1 }),
        }),
      ]),
    );
  });
});
