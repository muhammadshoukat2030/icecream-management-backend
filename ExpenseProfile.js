const mongoose = require("mongoose");

const expenseProfileSchema = new mongoose.Schema(
    {
        // ========================================================
        // PROFILE TYPE
        // ========================================================

        profileType: {
            type: String,
            enum: [
                "vendor",
                "worker"
            ],
            required: true,
            index: true
        },

        // ========================================================
        // BASIC INFORMATION
        // ========================================================

        name: {
            type: String,
            required: true,
            trim: true
        },

        phone: {
            type: String,
            default: "",
            trim: true
        },

        email: {
            type: String,
            default: "",
            trim: true
        },

        address: {
            type: String,
            default: "",
            trim: true
        },

        // ========================================================
        // WORKER INFORMATION
        // ========================================================

        role: {
            type: String,
            default: "",
            trim: true
        },

        salaryType: {
            type: String,
            enum: [
                "",
                "Monthly",
                "Daily"
            ],
            default: ""
        },

        salaryAmount: {
            type: Number,
            default: 0,
            min: 0
        },

        // ========================================================
        // OPENING BALANCE
        // ========================================================
        //
        // Amount already owed to this person before the new
        // profile system starts.
        //
        // Example:
        // Ali Electric Store is already owed Rs. 10,000.
        //
        // openingBalance = 10000
        // ========================================================

        openingBalance: {
            type: Number,
            default: 0,
            min: 0
        },

        // ========================================================
        // STATUS
        // ========================================================

        status: {
            type: String,
            enum: [
                "active",
                "inactive"
            ],
            default: "active",
            index: true
        },

        notes: {
            type: String,
            default: ""
        }
    },
    {
        timestamps: true,
        collection: "expenseProfiles"
    }
);


// ============================================================
// PROFILE LOOKUP INDEX
// ============================================================

expenseProfileSchema.index({
    profileType: 1,
    name: 1
});


const ExpenseProfile =
    mongoose.models.ExpenseProfile ||
    mongoose.model(
        "ExpenseProfile",
        expenseProfileSchema
    );


module.exports = ExpenseProfile;