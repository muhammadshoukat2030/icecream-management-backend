const mongoose = require("mongoose");

const paymentTransactionSchema = new mongoose.Schema(
    {
        // Offline-first / idempotency identifier
        id: {
            type: String,
            required: true,
            unique: true,
            index: true,
            trim: true
        },

        // Vendor / Payee / Worker receiving the payment
        profileId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "ExpenseProfile",
            required: true,
            index: true
        },

        // Actual amount paid
        amount: {
            type: Number,
            required: true,
            min: 0
        },

        // Date of payment
        date: {
            type: Date,
            required: true,
            index: true
        },

        // Optional internal note
        notes: {
            type: String,
            default: "",
            trim: true
        }
    },
    {
        timestamps: true,
        collection: "expensePayments"
    }
);

paymentTransactionSchema.index({
    profileId: 1,
    date: -1,
    _id: -1
});

const PaymentTransaction =
    mongoose.models.PaymentTransaction ||
    mongoose.model(
        "PaymentTransaction",
        paymentTransactionSchema
    );

module.exports = PaymentTransaction;