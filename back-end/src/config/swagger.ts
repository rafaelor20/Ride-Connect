import path from 'path';
import swaggerJsdoc from 'swagger-jsdoc';

const options: swaggerJsdoc.Options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Ride-Connect API',
      version: '1.0.0',
      description: 'API for the Ride-Connect application, an Uber-inspired ride-hailing service.',
    },
    servers: [
      {
        url: '/api',
        description: 'Docker / Nginx reverse proxy (default)',
      },
      {
        url: 'http://localhost:5000',
        description: 'Local development server',
      },
    ],
    tags: [
      {
        name: 'Authentication',
        description: 'Endpoints related to user authentication',
      },
      {
        name: 'Users',
        description: 'Endpoints related to user management',
      },
      {
        name: 'Rides',
        description: 'Endpoints related to ride management',
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
    },
    security: [
      {
        bearerAuth: [],
      },
    ],
  },
  // Works both in TypeScript dev (src/routers/*.ts) and compiled Docker builds (dist/routers/*.js)
  apis: [path.resolve(__dirname, '../routers/*.ts'), path.resolve(__dirname, '../routers/*.js')],
};

export const swaggerSpecs = swaggerJsdoc(options);
