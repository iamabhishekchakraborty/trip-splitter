@known
Feature: Outstanding acceptance criteria awaiting fixes

  Background:
    Given a private trip with an owner
    And Rahul joins as a member

  @batch2
  Scenario: A removed account is excluded from new expenses
    When the owner removes Rahul through REST
    Then Rahul is absent from payer and split choices

  @batch2
  Scenario: Account names stay consistent across existing memberships
    When Rahul changes his name from the home page
    Then the owner sees the new name in this trip

  @batch2
  Scenario: Transfers never inflate spending columns
    When Rahul records "Airport cab" for 5000
    And Owner records "Hotel booking" for 10000
    And Rahul records the suggested payment from a fresh ledger
    Then both spending columns total 15000

  @batch3
  Scenario: Missing descriptions have visible validation
    When Rahul submits an expense without a description
    Then the form explains the missing description
