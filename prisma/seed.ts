import 'dotenv/config';
import { PrismaClient, Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { ROLE_DEFAULT_PERMISSIONS, type RoleCode } from '../src/shared/constants/permissions.constants.js';

const connectionString =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/banca_rd?schema=public';

const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

interface SeedRole {
  code: RoleCode;
  name: string;
  description: string;
}

const ROLES: SeedRole[] = [
  {
    code: 'SUPER_ADMIN',
    name: 'Super Administrador',
    description: 'Administrador global de la plataforma SaaS.',
  },
  {
    code: 'OWNER',
    name: 'Propietario',
    description: 'Dueño del consorcio/organización con control total sobre bancas, dispositivos y suscripción.',
  },
  {
    code: 'ADMIN',
    name: 'Administrador',
    description: 'Administrador operativo de la organización con acceso completo a bancas y equipo.',
  },
  {
    code: 'MANAGER',
    name: 'Encargado / Supervisor',
    description: 'Supervisa bancas, aprueba topes, gestiona cuadres diarios, capital y clientes.',
  },
  {
    code: 'SELLER',
    name: 'Vendedor / Banquero',
    description: 'Emite tickets, cobra premios, registra abonos de fiado y realiza cierre diario.',
  },
];

interface SeedPlan {
  code: string;
  name: string;
  description: string;
  monthlyPrice: string;
  currency: string;
  maxDevices: number;
  maxBancas: number;
  maxUsers: number;
  limits: Prisma.InputJsonObject;
  revenueCatEntitlementId: string;
  isDefault: boolean;
  sortOrder: number;
  trialDays: number;
}

const PLANS: SeedPlan[] = [
  {
    code: 'BASIC',
    name: 'Plan Básico',
    description: 'Ideal para 1 banca con 1 terminal móvil y hasta 2 usuarios.',
    monthlyPrice: '19.00',
    currency: 'USD',
    maxDevices: 1,
    maxBancas: 1,
    maxUsers: 2,
    limits: {
      maxCustomers: 250,
      maxDailyTickets: 1500,
      allowCreditSales: true,
      allowWhatsAppShare: true,
      allowThermalPrint: true,
      allowSuperPale: true,
    },
    revenueCatEntitlementId: 'banca_basic',
    isDefault: true,
    sortOrder: 1,
    trialDays: 14,
  },
  {
    code: 'DUO',
    name: 'Plan Dúo',
    description: 'Para operaciones en crecimiento: hasta 2 dispositivos, 2 bancas y 5 usuarios.',
    monthlyPrice: '35.00',
    currency: 'USD',
    maxDevices: 2,
    maxBancas: 2,
    maxUsers: 5,
    limits: {
      maxCustomers: 1000,
      maxDailyTickets: 5000,
      allowCreditSales: true,
      allowWhatsAppShare: true,
      allowThermalPrint: true,
      allowSuperPale: true,
    },
    revenueCatEntitlementId: 'banca_duo',
    isDefault: false,
    sortOrder: 2,
    trialDays: 14,
  },
  {
    code: 'MULTI',
    name: 'Plan Multi',
    description: 'Consorcio mediano: hasta 5 dispositivos activos, 5 bancas y 15 usuarios.',
    monthlyPrice: '69.00',
    currency: 'USD',
    maxDevices: 5,
    maxBancas: 5,
    maxUsers: 15,
    limits: {
      maxCustomers: 5000,
      maxDailyTickets: 25000,
      allowCreditSales: true,
      allowWhatsAppShare: true,
      allowThermalPrint: true,
      allowSuperPale: true,
    },
    revenueCatEntitlementId: 'banca_multi',
    isDefault: false,
    sortOrder: 3,
    trialDays: 14,
  },
  {
    code: 'ENTERPRISE',
    name: 'Plan Empresarial',
    description: 'Consorcios grandes: hasta 25 dispositivos, 20 bancas y 100 usuarios con límites extensibles.',
    monthlyPrice: '199.00',
    currency: 'USD',
    maxDevices: 25,
    maxBancas: 20,
    maxUsers: 100,
    limits: {
      maxCustomers: null,
      maxDailyTickets: null,
      allowCreditSales: true,
      allowWhatsAppShare: true,
      allowThermalPrint: true,
      allowSuperPale: true,
      allowCustomBranding: true,
    },
    revenueCatEntitlementId: 'banca_enterprise',
    isDefault: false,
    sortOrder: 4,
    trialDays: 14,
  },
];

interface SeedDrawInput {
  slug: string;
  aliases?: string[];
  name: string;
  shortName: string;
  drawTime: string;
  sundayDrawTime?: string | null;
  sourceTimezone?: string;
  sourceDrawTime?: string | null;
  daysOfWeek?: number[];
  cutoffMinutesBeforeDraw?: number;
  expectedBallCount?: number;
  ballMin?: number;
  ballMax?: number;
  hasCentena?: boolean;
  supportsQuiniela?: boolean;
  supportsPale?: boolean;
  supportsTripleta?: boolean;
  supportsSuperPale?: boolean;
  sourceConfig?: Prisma.InputJsonObject;
  sortOrder: number;
}

interface SeedCompanyInput {
  slug: string;
  aliases: string[];
  name: string;
  shortName: string;
  country: string;
  logoKey: string;
  externalIds: Prisma.InputJsonObject;
  sortOrder: number;
  draws: SeedDrawInput[];
}

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

const LOTTERY_CATALOG: SeedCompanyInput[] = [
  {
    slug: 'nacional',
    aliases: ['loteria-nacional'],
    name: 'Lotería Nacional',
    shortName: 'Nacional',
    country: 'DO',
    logoKey: 'nacional',
    externalIds: { conectateId: 13, conectateSlug: 'nacional', loteriasDominicanasSlug: 'loteria-nacional' },
    sortOrder: 1,
    draws: [
      {
        slug: 'nacional/gana-mas',
        aliases: ['loteria-nacional/gana-mas'],
        name: 'Gana Más',
        shortName: 'Gana Más',
        drawTime: '14:30',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/nacional/gana-mas',
          loteriasDominicanasPath: '/loteria-nacional/gana-mas',
        },
        sortOrder: 1,
      },
      {
        slug: 'nacional/quiniela',
        aliases: ['loteria-nacional/quiniela', 'nacional/loteria-nacional'],
        name: 'Lotería Nacional',
        shortName: 'Nacional Noche',
        drawTime: '21:00',
        sundayDrawTime: '18:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/nacional/quiniela',
          loteriasDominicanasPath: '/loteria-nacional/quiniela',
        },
        sortOrder: 2,
      },
      {
        slug: 'nacional/juega-mas-pega-mas',
        aliases: ['loteria-nacional/juega-mas-pega-mas'],
        name: 'Juega + Pega +',
        shortName: 'Juega + Pega +',
        drawTime: '14:30',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 5,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        supportsSuperPale: false,
        sourceConfig: {
          conectateSlug: '/loterias/nacional/juega-mas-pega-mas',
          loteriasDominicanasPath: '/loteria-nacional/juega-mas-pega-mas',
        },
        sortOrder: 3,
      },
    ],
  },
  {
    slug: 'leidsa',
    aliases: ['leidsa-rd'],
    name: 'Leidsa',
    shortName: 'Leidsa',
    country: 'DO',
    logoKey: 'leidsa',
    externalIds: { conectateId: 15, conectateSlug: 'leidsa', loteriasDominicanasSlug: 'leidsa' },
    sortOrder: 2,
    draws: [
      {
        slug: 'leidsa/quiniela-pale',
        aliases: ['leidsa/quiniela-leidsa', 'leidsa/quiniela'],
        name: 'Quiniela Leidsa',
        shortName: 'Quiniela Leidsa',
        drawTime: '20:55',
        sundayDrawTime: '15:55',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/leidsa/quiniela-pale',
          loteriasDominicanasPath: '/leidsa/quiniela-pale',
        },
        sortOrder: 1,
      },
      {
        slug: 'leidsa/pega-3-mas',
        name: 'Pega 3 Más',
        shortName: 'Pega 3 Más',
        drawTime: '20:55',
        sundayDrawTime: '15:55',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/leidsa/pega-3-mas',
          loteriasDominicanasPath: '/leidsa/pega-3-mas',
        },
        sortOrder: 2,
      },
      {
        slug: 'leidsa/loto-pool',
        name: 'Loto Pool Leidsa',
        shortName: 'Loto Pool',
        drawTime: '20:55',
        sundayDrawTime: '15:55',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 5,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/leidsa/loto-pool',
          loteriasDominicanasPath: '/leidsa/loto-pool',
        },
        sortOrder: 3,
      },
      {
        slug: 'leidsa/super-kino-tv',
        name: 'Super Kino TV',
        shortName: 'Super Kino',
        drawTime: '20:55',
        sundayDrawTime: '15:55',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 20,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/leidsa/super-kino-tv',
          loteriasDominicanasPath: '/leidsa/super-kino-tv',
        },
        sortOrder: 4,
      },
      {
        slug: 'leidsa/loto-mas',
        aliases: ['leidsa/loto'],
        name: 'Loto / Loto Más',
        shortName: 'Loto Más',
        drawTime: '20:55',
        daysOfWeek: [3, 6],
        cutoffMinutesBeforeDraw: 15,
        expectedBallCount: 6,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/leidsa/loto-mas',
          loteriasDominicanasPath: '/leidsa/loto-mas',
        },
        sortOrder: 5,
      },
    ],
  },
  {
    slug: 'loto-real',
    aliases: ['loteria-real', 'real'],
    name: 'Lotería Real',
    shortName: 'Real',
    country: 'DO',
    logoKey: 'loto-real',
    externalIds: { conectateId: 5, conectateSlug: 'loto-real', loteriasDominicanasSlug: 'loto-real' },
    sortOrder: 3,
    draws: [
      {
        slug: 'loto-real/quiniela',
        aliases: ['loteria-real/quiniela'],
        name: 'Quiniela Real',
        shortName: 'Quiniela Real',
        drawTime: '12:55',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/loto-real/quiniela',
          loteriasDominicanasPath: '/loto-real/quiniela',
        },
        sortOrder: 1,
      },
      {
        slug: 'loto-real/loto-pool',
        name: 'Loto Pool Real',
        shortName: 'Loto Pool Real',
        drawTime: '12:55',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 4,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/loto-real/loto-pool',
          loteriasDominicanasPath: '/loto-real/loto-pool',
        },
        sortOrder: 2,
      },
      {
        slug: 'loto-real/pega-4',
        name: 'Pega 4 Real',
        shortName: 'Pega 4 Real',
        drawTime: '12:55',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 4,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/loto-real/pega-4',
          loteriasDominicanasPath: '/loto-real/pega-4',
        },
        sortOrder: 3,
      },
      {
        slug: 'loto-real/nueva-yol-real',
        name: 'Nueva Yol Real',
        shortName: 'Nueva Yol Real',
        drawTime: '12:55',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/loto-real/nueva-yol-real',
          loteriasDominicanasPath: '/loto-real/nueva-yol-real',
        },
        sortOrder: 4,
      },
      {
        slug: 'loto-real/quinielita',
        aliases: ['loto-real/tu-fecha-real'],
        name: 'Tu Fecha Real',
        shortName: 'Tu Fecha Real',
        drawTime: '12:55',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 1,
        supportsQuiniela: true,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/loto-real/quinielita',
          loteriasDominicanasPath: '/loto-real/quinielita',
        },
        sortOrder: 5,
      },
      {
        slug: 'loto-real/loto',
        name: 'Loto Real',
        shortName: 'Loto Real',
        drawTime: '12:55',
        daysOfWeek: [2, 5],
        cutoffMinutesBeforeDraw: 15,
        expectedBallCount: 6,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/loto-real/loto',
          loteriasDominicanasPath: '/loto-real/loto',
        },
        sortOrder: 6,
      },
    ],
  },
  {
    slug: 'loteka',
    aliases: [],
    name: 'Loteka',
    shortName: 'Loteka',
    country: 'DO',
    logoKey: 'loteka',
    externalIds: { conectateId: 12, conectateSlug: 'loteka', loteriasDominicanasSlug: 'loteka' },
    sortOrder: 4,
    draws: [
      {
        slug: 'loteka/quiniela',
        aliases: ['loteka/quiniela-mega-decenas', 'loteka/quiniela-loteka'],
        name: 'Quiniela Loteka',
        shortName: 'Loteka',
        drawTime: '19:55',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/loteka/quiniela-mega-decenas',
          loteriasDominicanasPath: '/loteka/quiniela',
        },
        sortOrder: 1,
      },
      {
        slug: 'loteka/mega-chances',
        name: 'Mega Chances',
        shortName: 'Mega Chances',
        drawTime: '19:55',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 5,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/loteka/mega-chances',
          loteriasDominicanasPath: '/loteka/mega-chances',
        },
        sortOrder: 2,
      },
      {
        slug: 'loteka/toca-3',
        name: 'Toca 3',
        shortName: 'Toca 3',
        drawTime: '19:55',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/loteka/toca-3',
          loteriasDominicanasPath: '/loteka/toca-3',
        },
        sortOrder: 3,
      },
      {
        slug: 'loteka/megalotto',
        name: 'MegaLotto',
        shortName: 'MegaLotto',
        drawTime: '19:55',
        daysOfWeek: [1, 4],
        cutoffMinutesBeforeDraw: 15,
        expectedBallCount: 6,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/loteka/megalotto',
          loteriasDominicanasPath: '/loteka/megalotto',
        },
        sortOrder: 4,
      },
    ],
  },
  {
    slug: 'lotedom',
    aliases: [],
    name: 'LoteDom',
    shortName: 'LoteDom',
    country: 'DO',
    logoKey: 'lotedom',
    externalIds: { conectateId: 7, conectateSlug: 'lotedom', loteriasDominicanasSlug: 'lotedom' },
    sortOrder: 5,
    draws: [
      {
        slug: 'lotedom/quiniela',
        aliases: ['lotedom/quiniela-lotedom'],
        name: 'Quiniela LoteDom',
        shortName: 'LoteDom',
        drawTime: '12:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/lotedom/quiniela',
          loteriasDominicanasPath: '/lotedom',
        },
        sortOrder: 1,
      },
      {
        slug: 'lotedom/el-quemaito-mayor',
        name: 'El Quemaito Mayor',
        shortName: 'Quemaito Mayor',
        drawTime: '12:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 1,
        supportsQuiniela: true,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/lotedom/el-quemaito-mayor',
          loteriasDominicanasPath: '/lotedom/el-quemaito-mayor',
        },
        sortOrder: 2,
      },
      {
        slug: 'lotedom/agarra-4',
        name: 'Agarra 4',
        shortName: 'Agarra 4',
        drawTime: '12:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 4,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/lotedom/agarra-4',
          loteriasDominicanasPath: '/lotedom/agarra-4',
        },
        sortOrder: 3,
      },
    ],
  },
  {
    slug: 'la-primera',
    aliases: [],
    name: 'La Primera',
    shortName: 'La Primera',
    country: 'DO',
    logoKey: 'la-primera',
    externalIds: { conectateId: 1, conectateSlug: 'la-primera', loteriasDominicanasSlug: 'la-primera' },
    sortOrder: 6,
    draws: [
      {
        slug: 'la-primera/quiniela-medio-dia',
        aliases: ['la-primera/dia'],
        name: 'La Primera Día',
        shortName: 'Primera 12PM',
        drawTime: '12:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/la-primera/quiniela-medio-dia',
          loteriasDominicanasPath: '/la-primera/quiniela-medio-dia',
        },
        sortOrder: 1,
      },
      {
        slug: 'la-primera/quiniela-noche',
        aliases: ['la-primera/noche'],
        name: 'La Primera Noche',
        shortName: 'Primera 8PM',
        drawTime: '20:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/la-primera/quiniela-noche',
          loteriasDominicanasPath: '/la-primera/quiniela-noche',
        },
        sortOrder: 2,
      },
      {
        slug: 'la-primera/el-quinielon-dia',
        name: 'El Quinielón Día',
        shortName: 'Quinielón Día',
        drawTime: '12:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 1,
        supportsQuiniela: true,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/la-primera/el-quinielon-dia',
          loteriasDominicanasPath: '/la-primera/el-quinielon-dia',
        },
        sortOrder: 3,
      },
      {
        slug: 'la-primera/el-quinielon-noche',
        name: 'El Quinielón Noche',
        shortName: 'Quinielón Noche',
        drawTime: '20:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 1,
        supportsQuiniela: true,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/la-primera/el-quinielon-noche',
          loteriasDominicanasPath: '/la-primera/el-quinielon-noche',
        },
        sortOrder: 4,
      },
      {
        slug: 'la-primera/loto-5',
        name: 'Loto 5 La Primera',
        shortName: 'Loto 5',
        drawTime: '20:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 5,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/la-primera/loto-5',
          loteriasDominicanasPath: '/la-primera/loto-5',
        },
        sortOrder: 5,
      },
    ],
  },
  {
    slug: 'la-suerte-dominicana',
    aliases: ['la-suerte'],
    name: 'La Suerte Dominicana',
    shortName: 'La Suerte',
    country: 'DO',
    logoKey: 'la-suerte-dominicana',
    externalIds: {
      conectateId: 3,
      conectateSlug: 'la-suerte-dominicana',
      loteriasDominicanasSlug: 'la-suerte-dominicana',
    },
    sortOrder: 7,
    draws: [
      {
        slug: 'la-suerte-dominicana/quiniela',
        aliases: ['la-suerte-dominicana/12-30'],
        name: 'La Suerte 12:30',
        shortName: 'La Suerte 12:30',
        drawTime: '12:30',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/la-suerte-dominicana/quiniela',
          loteriasDominicanasPath: '/la-suerte-dominicana/quiniela',
        },
        sortOrder: 1,
      },
      {
        slug: 'la-suerte-dominicana/quiniela-tarde',
        aliases: ['la-suerte-dominicana/18-00'],
        name: 'La Suerte 18:00',
        shortName: 'La Suerte 6PM',
        drawTime: '18:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/la-suerte-dominicana/quiniela-tarde',
          loteriasDominicanasPath: '/la-suerte-dominicana/quiniela-tarde',
        },
        sortOrder: 2,
      },
    ],
  },
  {
    slug: 'anguilla',
    aliases: ['anguila'],
    name: 'Lotería Anguila',
    shortName: 'Anguila',
    country: 'AI',
    logoKey: 'anguilla',
    externalIds: { conectateId: 2, conectateSlug: 'anguilla', loteriasDominicanasSlug: 'anguila' },
    sortOrder: 8,
    draws: [
      {
        slug: 'anguilla/anguila-10-am',
        aliases: ['anguila/anguila-manana', 'anguilla/anguila-manana'],
        name: 'Anguila Mañana 10:00 AM',
        shortName: 'Anguila 10AM',
        drawTime: '10:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/anguilla/anguila-10-am',
          loteriasDominicanasPath: '/anguila',
        },
        sortOrder: 1,
      },
      {
        slug: 'anguilla/anguila-12-pm',
        aliases: ['anguila/anguila-medio-dia', 'anguilla/anguila-medio-dia'],
        name: 'Anguila Medio Día 1:00 PM',
        shortName: 'Anguila 1PM',
        drawTime: '13:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/anguilla/anguila-12-pm',
          loteriasDominicanasPath: '/anguila',
        },
        sortOrder: 2,
      },
      {
        slug: 'anguilla/anguila-5-pm',
        aliases: ['anguila/anguila-tarde', 'anguilla/anguila-tarde'],
        name: 'Anguila Tarde 6:00 PM',
        shortName: 'Anguila 6PM',
        drawTime: '18:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/anguilla/anguila-5-pm',
          loteriasDominicanasPath: '/anguila',
        },
        sortOrder: 3,
      },
      {
        slug: 'anguilla/anguila-9-pm',
        aliases: ['anguila/anguila-noche', 'anguilla/anguila-noche'],
        name: 'Anguila Noche 9:00 PM',
        shortName: 'Anguila 9PM',
        drawTime: '21:00',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/anguilla/anguila-9-pm',
          loteriasDominicanasPath: '/anguila',
        },
        sortOrder: 4,
      },
    ],
  },
  {
    slug: 'king-lottery',
    aliases: ['king'],
    name: 'King Lottery',
    shortName: 'King Lottery',
    country: 'SX',
    logoKey: 'king-lottery',
    externalIds: { conectateId: 9991, conectateSlug: 'king-lottery' },
    sortOrder: 9,
    draws: [
      {
        slug: 'king-lottery/quiniela-dia',
        name: 'King Lottery Día',
        shortName: 'King Día',
        drawTime: '12:30',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/king-lottery/quiniela-dia',
        },
        sortOrder: 1,
      },
      {
        slug: 'king-lottery/quiniela-noche',
        name: 'King Lottery Noche',
        shortName: 'King Noche',
        drawTime: '19:30',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/king-lottery/quiniela-noche',
        },
        sortOrder: 2,
      },
      {
        slug: 'king-lottery/pick-3-dia',
        name: 'King Lottery Pick 3 Día',
        shortName: 'King Pick 3 Día',
        drawTime: '12:30',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/king-lottery/pick-3-dia',
        },
        sortOrder: 3,
      },
      {
        slug: 'king-lottery/pick-3-noche',
        name: 'King Lottery Pick 3 Noche',
        shortName: 'King Pick 3 Noche',
        drawTime: '19:30',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/king-lottery/pick-3-noche',
        },
        sortOrder: 4,
      },
      {
        slug: 'king-lottery/pick-4-dia',
        name: 'King Lottery Pick 4 Día',
        shortName: 'King Pick 4 Día',
        drawTime: '12:30',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 4,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/king-lottery/pick-4-dia',
        },
        sortOrder: 5,
      },
      {
        slug: 'king-lottery/pick-4-noche',
        name: 'King Lottery Pick 4 Noche',
        shortName: 'King Pick 4 Noche',
        drawTime: '19:30',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 4,
        supportsQuiniela: false,
        supportsPale: false,
        supportsTripleta: false,
        sourceConfig: {
          conectateSlug: '/loterias/king-lottery/pick-4-noche',
        },
        sortOrder: 6,
      },
    ],
  },
  {
    slug: 'florida',
    aliases: ['loteria-de-florida', 'americanas-florida'],
    name: 'Florida Lottery',
    shortName: 'Florida',
    country: 'US',
    logoKey: 'florida',
    externalIds: { conectateSlug: 'americanas', loteriasDominicanasSlug: 'americanas' },
    sortOrder: 10,
    draws: [
      {
        slug: 'americanas/florida-dia',
        aliases: ['americanas/florida-tarde', 'florida/dia'],
        name: 'Florida Día',
        shortName: 'Florida Día',
        drawTime: '13:30',
        sourceTimezone: 'America/New_York',
        sourceDrawTime: '13:30',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        hasCentena: true,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/americanas/florida-dia',
          loteriasDominicanasPath: '/americanas/florida-tarde',
          lotteryUsaUrl: 'https://www.lotteryusa.com/florida/midday-pick-3/',
        },
        sortOrder: 1,
      },
      {
        slug: 'americanas/florida-noche',
        aliases: ['florida/noche'],
        name: 'Florida Noche',
        shortName: 'Florida Noche',
        drawTime: '21:45',
        sourceTimezone: 'America/New_York',
        sourceDrawTime: '21:45',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        hasCentena: true,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/americanas/florida-noche',
          loteriasDominicanasPath: '/americanas/florida-noche',
          lotteryUsaUrl: 'https://www.lotteryusa.com/florida/pick-3/',
        },
        sortOrder: 2,
      },
    ],
  },
  {
    slug: 'new-york',
    aliases: ['nueva-york', 'ny', 'americanas-ny'],
    name: 'New York Lottery',
    shortName: 'New York',
    country: 'US',
    logoKey: 'new-york',
    externalIds: { conectateSlug: 'americanas', loteriasDominicanasSlug: 'americanas' },
    sortOrder: 11,
    draws: [
      {
        slug: 'americanas/new-york-medio-dia',
        aliases: ['americanas/new-york-tarde', 'new-york/dia'],
        name: 'New York Tarde',
        shortName: 'NY Tarde',
        drawTime: '14:30',
        sourceTimezone: 'America/New_York',
        sourceDrawTime: '14:30',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        hasCentena: true,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/americanas/new-york-medio-dia',
          loteriasDominicanasPath: '/americanas/new-york-medio-dia',
          lotteryUsaUrl: 'https://www.lotteryusa.com/new-york/midday-numbers/',
          nyGovEndpoint: 'https://data.ny.gov/resource/hsys-3def.json',
          nyGovField: 'midday_daily',
        },
        sortOrder: 1,
      },
      {
        slug: 'americanas/new-york-noche',
        aliases: ['new-york/noche'],
        name: 'New York Noche',
        shortName: 'NY Noche',
        drawTime: '22:30',
        sourceTimezone: 'America/New_York',
        sourceDrawTime: '22:30',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        hasCentena: true,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/americanas/new-york-noche',
          loteriasDominicanasPath: '/americanas/new-york-noche',
          lotteryUsaUrl: 'https://www.lotteryusa.com/new-york/numbers/',
          nyGovEndpoint: 'https://data.ny.gov/resource/hsys-3def.json',
          nyGovField: 'evening_daily',
        },
        sortOrder: 2,
      },
    ],
  },
  {
    slug: 'new-jersey',
    aliases: ['nj', 'americanas-nj'],
    name: 'New Jersey Lottery',
    shortName: 'New Jersey',
    country: 'US',
    logoKey: 'new-jersey',
    externalIds: { conectateSlug: 'americanas', loteriasDominicanasSlug: 'americanas' },
    sortOrder: 12,
    draws: [
      {
        slug: 'americanas/new-jersey-dia',
        aliases: ['new-jersey/dia'],
        name: 'New Jersey Día',
        shortName: 'NJ Día',
        drawTime: '12:59',
        sourceTimezone: 'America/New_York',
        sourceDrawTime: '12:59',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        hasCentena: true,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/americanas/new-jersey-dia',
          loteriasDominicanasPath: '/americanas/new-jersey-dia',
          lotteryUsaUrl: 'https://www.lotteryusa.com/new-jersey/midday-pick-3/',
        },
        sortOrder: 1,
      },
      {
        slug: 'americanas/new-jersey-noche',
        aliases: ['new-jersey/noche'],
        name: 'New Jersey Noche',
        shortName: 'NJ Noche',
        drawTime: '22:57',
        sourceTimezone: 'America/New_York',
        sourceDrawTime: '22:57',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        hasCentena: true,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/americanas/new-jersey-noche',
          loteriasDominicanasPath: '/americanas/new-jersey-noche',
          lotteryUsaUrl: 'https://www.lotteryusa.com/new-jersey/pick-3/',
        },
        sortOrder: 2,
      },
    ],
  },
  {
    slug: 'georgia',
    aliases: ['ga', 'americanas-ga'],
    name: 'Georgia Lottery',
    shortName: 'Georgia',
    country: 'US',
    logoKey: 'georgia',
    externalIds: { conectateSlug: 'americanas', loteriasDominicanasSlug: 'americanas' },
    sortOrder: 13,
    draws: [
      {
        slug: 'americanas/georgia-dia',
        aliases: ['georgia/dia'],
        name: 'Georgia Día',
        shortName: 'Georgia Día',
        drawTime: '12:29',
        sourceTimezone: 'America/New_York',
        sourceDrawTime: '12:29',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        hasCentena: true,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/americanas/georgia-dia',
          loteriasDominicanasPath: '/americanas/georgia-dia',
          lotteryUsaUrl: 'https://www.lotteryusa.com/georgia/midday-3/',
        },
        sortOrder: 1,
      },
      {
        slug: 'americanas/georgia-tarde',
        aliases: ['georgia/tarde'],
        name: 'Georgia Tarde',
        shortName: 'Georgia Tarde',
        drawTime: '18:59',
        sourceTimezone: 'America/New_York',
        sourceDrawTime: '18:59',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        hasCentena: true,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/americanas/georgia-tarde',
          loteriasDominicanasPath: '/americanas/georgia-tarde',
          lotteryUsaUrl: 'https://www.lotteryusa.com/georgia/cash-3-evening/',
        },
        sortOrder: 2,
      },
      {
        slug: 'americanas/georgia-noche',
        aliases: ['georgia/noche'],
        name: 'Georgia Noche',
        shortName: 'Georgia Noche',
        drawTime: '23:34',
        sourceTimezone: 'America/New_York',
        sourceDrawTime: '23:34',
        cutoffMinutesBeforeDraw: 10,
        expectedBallCount: 3,
        hasCentena: true,
        supportsSuperPale: true,
        sourceConfig: {
          conectateSlug: '/loterias/americanas/georgia-noche',
          loteriasDominicanasPath: '/americanas/georgia-noche',
          lotteryUsaUrl: 'https://www.lotteryusa.com/georgia/cash-3/',
        },
        sortOrder: 3,
      },
    ],
  },
];

async function seedRoles() {
  for (const role of ROLES) {
    await prisma.role.upsert({
      where: { code: role.code },
      create: {
        code: role.code,
        name: role.name,
        description: role.description,
        defaultPermissions: ROLE_DEFAULT_PERMISSIONS[role.code],
      },
      update: {
        name: role.name,
        description: role.description,
        defaultPermissions: ROLE_DEFAULT_PERMISSIONS[role.code],
      },
    });
  }
}

async function seedPlans() {
  for (const plan of PLANS) {
    await prisma.plan.upsert({
      where: { code: plan.code },
      create: {
        code: plan.code,
        name: plan.name,
        description: plan.description,
        monthlyPrice: new Prisma.Decimal(plan.monthlyPrice),
        currency: plan.currency,
        maxDevices: plan.maxDevices,
        maxBancas: plan.maxBancas,
        maxUsers: plan.maxUsers,
        limits: plan.limits,
        revenueCatEntitlementId: plan.revenueCatEntitlementId,
        isDefault: plan.isDefault,
        isActive: true,
        sortOrder: plan.sortOrder,
        trialDays: plan.trialDays,
      },
      update: {
        name: plan.name,
        description: plan.description,
        monthlyPrice: new Prisma.Decimal(plan.monthlyPrice),
        currency: plan.currency,
        maxDevices: plan.maxDevices,
        maxBancas: plan.maxBancas,
        maxUsers: plan.maxUsers,
        limits: plan.limits,
        revenueCatEntitlementId: plan.revenueCatEntitlementId,
        isDefault: plan.isDefault,
        isActive: true,
        sortOrder: plan.sortOrder,
        trialDays: plan.trialDays,
      },
    });
  }
}

async function seedSystemConfig() {
  await prisma.systemConfig.upsert({
    where: { id: 'default' },
    create: {
      id: 'default',
      subscriptionsEnforcementEnabled: false,
      deviceBindingEnforcementEnabled: true,
      minAppVersion: '1.0.0',
      subscriptionGraceDays: 7,
      defaultTicketExpirationDays: 90,
      requireConsensusForAutoSettle: false,
      supportPhone: '+18090000000',
      supportEmail: 'soporte@banca.galvezwilber.com',
      upgradeUrl: 'https://banca.galvezwilber.com/planes',
    },
    update: {},
  });
}

async function seedLotteryCatalog() {
  let companyCount = 0;
  let drawCount = 0;

  for (const comp of LOTTERY_CATALOG) {
    const company = await prisma.lotteryCompany.upsert({
      where: { slug: comp.slug },
      create: {
        slug: comp.slug,
        aliases: comp.aliases,
        name: comp.name,
        shortName: comp.shortName,
        country: comp.country,
        logoKey: comp.logoKey,
        externalIds: comp.externalIds,
        sortOrder: comp.sortOrder,
        isActive: true,
      },
      update: {
        aliases: comp.aliases,
        name: comp.name,
        shortName: comp.shortName,
        country: comp.country,
        logoKey: comp.logoKey,
        externalIds: comp.externalIds,
        sortOrder: comp.sortOrder,
        isActive: true,
      },
    });
    companyCount++;

    for (const draw of comp.draws) {
      await prisma.lotteryDraw.upsert({
        where: { slug: draw.slug },
        create: {
          companyId: company.id,
          slug: draw.slug,
          aliases: draw.aliases ?? [],
          name: draw.name,
          shortName: draw.shortName,
          drawTime: draw.drawTime,
          sundayDrawTime: draw.sundayDrawTime ?? null,
          sourceTimezone: draw.sourceTimezone ?? 'America/Santo_Domingo',
          sourceDrawTime: draw.sourceDrawTime ?? null,
          daysOfWeek: draw.daysOfWeek ?? ALL_DAYS,
          cutoffMinutesBeforeDraw: draw.cutoffMinutesBeforeDraw ?? 10,
          expectedBallCount: draw.expectedBallCount ?? 3,
          ballMin: draw.ballMin ?? 0,
          ballMax: draw.ballMax ?? 99,
          hasCentena: draw.hasCentena ?? false,
          supportsQuiniela: draw.supportsQuiniela ?? true,
          supportsPale: draw.supportsPale ?? true,
          supportsTripleta: draw.supportsTripleta ?? true,
          supportsSuperPale: draw.supportsSuperPale ?? false,
          sourceConfig: draw.sourceConfig ?? Prisma.JsonNull,
          sortOrder: draw.sortOrder,
          isActive: true,
        },
        update: {
          companyId: company.id,
          aliases: draw.aliases ?? [],
          name: draw.name,
          shortName: draw.shortName,
          drawTime: draw.drawTime,
          sundayDrawTime: draw.sundayDrawTime ?? null,
          sourceTimezone: draw.sourceTimezone ?? 'America/Santo_Domingo',
          sourceDrawTime: draw.sourceDrawTime ?? null,
          daysOfWeek: draw.daysOfWeek ?? ALL_DAYS,
          cutoffMinutesBeforeDraw: draw.cutoffMinutesBeforeDraw ?? 10,
          expectedBallCount: draw.expectedBallCount ?? 3,
          ballMin: draw.ballMin ?? 0,
          ballMax: draw.ballMax ?? 99,
          hasCentena: draw.hasCentena ?? false,
          supportsQuiniela: draw.supportsQuiniela ?? true,
          supportsPale: draw.supportsPale ?? true,
          supportsTripleta: draw.supportsTripleta ?? true,
          supportsSuperPale: draw.supportsSuperPale ?? false,
          sourceConfig: draw.sourceConfig ?? Prisma.JsonNull,
          sortOrder: draw.sortOrder,
          isActive: true,
        },
      });
      drawCount++;
    }
  }

  return { companyCount, drawCount };
}

async function main() {
  console.log('Iniciando seed idempotente de Banca RD...');
  await seedRoles();
  await seedPlans();
  await seedSystemConfig();
  const { companyCount, drawCount } = await seedLotteryCatalog();
  console.log(
    `Seed completado: ${ROLES.length} roles, ${PLANS.length} planes, 1 SystemConfig, ${companyCount} compañías y ${drawCount} sorteos.`,
  );
}

main()
  .catch((err) => {
    console.error('Error ejecutando seed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
