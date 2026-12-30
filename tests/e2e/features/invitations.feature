Feature: Email sign-in and single-use invitations

  @auth
  Scenario: A blocked Google script and limited email delivery leave a way to retry
    Given Google cannot load on the sign-in page
    When an email login request hits the rate limit
    Then the sign-in page keeps the address and explains when to retry

  @smoke @auth
  Scenario: A returning owner invites a new member by email
    Given an existing owner signs in through Mailpit
    When the owner creates a trip from the home page
    And the owner creates a member invitation for Priya
    Then the owner's email cannot accept Priya's invitation
    When Priya follows the invitation and signs in through Mailpit
    Then Priya joins once as a member and sees no account emails
    And the owner sees a used invitation without its email and token
    And Priya cannot use the link twice
    And signing out clears the group list

  @api
  Scenario: A second invitation cannot change roles or reveal another trip
    Given a private trip with an owner
    And Priya joins as a member
    And the owner creates another private trip
    Then Priya sees only the shared trip through REST
    And a second invite cannot change Priya's existing role
