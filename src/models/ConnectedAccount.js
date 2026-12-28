
import mongoose from 'mongoose';

const connectedAccountSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    platform: {
      type: String,
      enum: [
        'google-ads',
        'meta-ads',
        'shopify',
        'ga4',
        'merchant',
        'merchant-center',
        'gtm',
      ],
      required: true,
    },

    accountName: {
      type: String,
      default: '',
    },

    status: {
      type: String,
      enum: ['connected', 'disconnected', 'error'],
      default: 'disconnected',
    },

    connectedAt: {
      type: Date,
      default: null,
    },

    accessToken: {
      type: String,
      default: null,
    },

    refreshToken: {
      type: String,
      default: null,
    },

    tokenExpiresAt: {
      type: Date,
      default: null,
    },

    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  { timestamps: true }
);

connectedAccountSchema.index(
  { userId: 1, platform: 1 },
  { unique: true }
);

export default mongoose.model(
  'ConnectedAccount',
  connectedAccountSchema
);
