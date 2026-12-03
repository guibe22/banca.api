import { prisma } from '../../config/database.js';

export class PlansService {
  async listPublicPlans() {
    const plans = await prisma.plan.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { monthlyPrice: 'asc' }],
      select: {
        id: true,
        code: true,
        name: true,
        description: true,
        monthlyPrice: true,
        currency: true,
        maxDevices: true,
        maxBancas: true,
        maxUsers: true,
        limits: true,
        revenueCatEntitlementId: true,
        isDefault: true,
        sortOrder: true,
        trialDays: true,
      },
    });

    return plans.map((plan) => ({
      ...plan,
      monthlyPrice: plan.monthlyPrice.toFixed(2),
    }));
  }
}

export const plansService = new PlansService();
