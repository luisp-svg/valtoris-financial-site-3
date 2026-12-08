export const fixtures = {
  "pslf_midway": {
    "household": {
      "adjustedGrossIncome": 68000,
      "spouseAdjustedGrossIncome": null,
      "filingStatus": "HeadOfHousehold",
      "dependents": 2,
      "state": "ID",
      "workingTowardsPslf": true,
      "annualIncomeGrowth": 0
    },
    "loans": [
      {
        "loanType": "DIRECT STAFFORD UNSUBSIDIZED",
        "principalBalance": 89400,
        "interestBalance": 0,
        "interestRate": 0.056,
        "disbursedAmount": 89400,
        "idrMonthsInRepayment": 60,
        "pslfCount": 60
      },
      {
        "loanType": "DIRECT STAFFORD UNSUBSIDIZED",
        "principalBalance": 18800,
        "interestBalance": 0,
        "interestRate": 0.0445,
        "disbursedAmount": 18800,
        "idrMonthsInRepayment": 60,
        "pslfCount": 60
      }
    ]
  },
  "joint_return_two_incomes": {
    "household": {
      "adjustedGrossIncome": 145000,
      "spouseAdjustedGrossIncome": 95000,
      "filingStatus": "MarriedFilingJointly",
      "dependents": 1,
      "state": "ID",
      "workingTowardsPslf": false,
      "annualIncomeGrowth": 0
    },
    "loans": [
      {
        "loanType": "DIRECT STAFFORD UNSUBSIDIZED",
        "principalBalance": 118600,
        "interestBalance": 0,
        "interestRate": 0.06875,
        "disbursedAmount": 118600,
        "idrMonthsInRepayment": 0,
        "pslfCount": 0
      },
      {
        "loanType": "DIRECT STAFFORD UNSUBSIDIZED",
        "principalBalance": 41400,
        "interestBalance": 0,
        "interestRate": 0.0528,
        "disbursedAmount": 41400,
        "idrMonthsInRepayment": 0,
        "pslfCount": 0
      }
    ]
  },
  "missing_dates": {
    "household": {
      "adjustedGrossIncome": 52000,
      "filingStatus": "Single",
      "dependents": 0,
      "state": "IL",
      "workingTowardsPslf": false
    },
    "loans": [
      {
        "loanType": "DIRECT STAFFORD UNSUBSIDIZED",
        "principalBalance": 24000,
        "interestRate": 0.06
      }
    ]
  },
  "mixed_parent_plus": {
    "household": {
      "adjustedGrossIncome": 52000,
      "filingStatus": "Single",
      "dependents": 0,
      "state": "IL",
      "workingTowardsPslf": false
    },
    "loans": [
      {
        "loanType": "DIRECT STAFFORD UNSUBSIDIZED",
        "principalBalance": 24000,
        "interestRate": 0.06
      },
      {
        "loanType": "DIRECT PARENT PLUS",
        "principalBalance": 12000,
        "interestRate": 0.07
      }
    ]
  }
}
