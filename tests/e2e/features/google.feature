@auth @google
Feature: Google popup sign-in and private trips

  @smoke
  Scenario: A new user signs in without an invitation
    Given a signed-out visitor with the simulated Google button
    When the visitor signs in with Google as Owner
    Then the new account has no trips
    When the owner creates a trip from the home page
    Then refreshing keeps the owner signed in without another Google request

  Scenario: An invited friend can retry, join once, record spending and return
    Given a private trip with an owner
    And the owner creates another private trip
    And a signed-out visitor opens Priya's invitation with the simulated Google button
    When the visitor cancels Google and retries after a rejected credential
    And the visitor signs in with Google as Rahul
    Then the wrong account cannot join and can sign out to retry
    When the visitor signs in with Google as Priya
    Then Google sign-in opens the invited trip exactly once
    When Priya records "Taxi" for 300
    Then Priya can sign out and return with Google to just that trip and expense

  Scenario: Switching to Google after requesting an email link
    Given a private trip with an owner
    And a signed-out visitor opens Priya's invitation with the simulated Google button
    When the visitor requests an email link for Priya without opening it
    And the visitor signs in with Google as Priya
    Then Google sign-in opens the invited trip exactly once
