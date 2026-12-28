@participants
Feature: Trip participants and financial history

  Background:
    Given a private trip with an owner
    And Rahul joins as a member

  Scenario: A removed account is excluded from new expenses
    When the owner removes Rahul through REST
    Then Rahul is absent from payer and split choices
    And only the owner appears in the summary and member count

  Scenario: Account names stay consistent across existing memberships
    Given Rahul owns another trip
    When Rahul changes his name from the home page
    Then the owner sees the new name in this trip
    And the other trip uses the new name too

  Scenario: Transfers never inflate spending columns
    When Rahul records "Airport cab" for 5000
    And Owner records "Hotel booking" for 10000
    And Rahul records the suggested payment from a fresh ledger
    Then both spending columns total 15000

  Scenario: A former member can settle a historic debt and rejoin once
    When Owner records "Dinner" for 300
    And the owner removes Rahul through REST
    Then Rahul is absent from payer and split choices
    And Rahul still owes 150 as a former member
    When the owner records the outstanding transfer
    And Rahul rejoins the trip
    Then Rahul has one active participant record and the original settled history
