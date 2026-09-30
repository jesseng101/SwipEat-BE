import { PrismaClient } from '@prisma/client';

/** The one PrismaClient for the whole process; reads DATABASE_URL from the environment. */
export const prisma = new PrismaClient();
